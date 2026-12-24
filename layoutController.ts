import type {
  DockviewApi,
  DockviewGroupPanel,
  IDockviewPanel,
  Orientation,
  SerializedDockview,
} from "dockview-react";

import { randomUUID } from "~/lib/utils";

import {
  browserLayoutStorage,
  CHAT_MINIMUM,
  clampBox,
  defaultSize,
  findLayoutByName,
  fitGrid,
  fitLayout,
  groupSizes,
  isPanelId,
  normalizeLayoutName,
  PANEL_IDS,
  PANEL_MINIMUM,
  PANEL_PLACEMENT,
  parseGrid,
  parseLayout,
  presetLayout,
  readCurrentLayout,
  readSavedLayouts,
  sideSizes,
  writeCurrentLayout,
  writeSavedLayouts,
  type FloatingBox,
  type LayoutGrid,
  type LayoutNode,
  type LayoutPreset,
  type LayoutStorage,
  type PanelId,
  type SavedLayout,
  type SizeHint,
  type StudioLayout,
} from "./layoutModel";

export const PANEL_EVENT = "unify:panel";
export const VISIBILITY_EVENT = "unify:visibility";
export const PANEL_COMPONENT = "panel";

export interface StudioPanelRequest {
  readonly id: string;
  readonly action: "show" | "hide" | "toggle";
}

export interface StudioVisibility {
  readonly ids: ReadonlyArray<PanelId>;
}

export interface StudioSnapshot {
  readonly open: ReadonlyArray<PanelId>;
  readonly floating: ReadonlyArray<PanelId>;
  /** Panels whose Dockview slot is in the document, so their content can mount. */
  readonly mounted: ReadonlyArray<PanelId>;
  readonly maximized: ReadonlyArray<PanelId>;
  readonly saved: ReadonlyArray<SavedLayout>;
}

type DockPlace =
  | { readonly group: DockviewGroupPanel; readonly position: "center" | "right" | "bottom" }
  | { readonly position: "left" | "right" | "bottom" };

interface Size {
  readonly width: number;
  readonly height: number;
}

const SAVE_DELAY_MS = 300;
/** Slack for borders and fractional pixels when telling whether a window fills the workspace. */
const FILL_TOLERANCE = 4;
const ADD_DIRECTION = { center: "within", left: "left", right: "right", bottom: "below" } as const;

function sameIds(left: ReadonlyArray<PanelId>, right: ReadonlyArray<PanelId>) {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function createHost(id: PanelId) {
  const host = document.createElement("div");
  host.className = "flex size-full min-h-0 min-w-0 flex-col overflow-hidden";
  host.dataset.studioPanel = id;
  return host;
}

function createHosts(): Readonly<Record<PanelId, HTMLElement>> {
  return {
    chat: createHost("chat"),
    projects: createHost("projects"),
    uncategorized: createHost("uncategorized"),
    agent: createHost("agent"),
    activity: createHost("activity"),
    search: createHost("search"),
    notes: createHost("notes"),
    inspector: createHost("inspector"),
    terminal: createHost("terminal"),
    tools: createHost("tools"),
  };
}

function minimumOf(id: PanelId) {
  const minimum = id === "chat" ? CHAT_MINIMUM : PANEL_MINIMUM;
  return { minimumWidth: minimum.width, minimumHeight: minimum.height };
}

type SerializedGrid = SerializedDockview["grid"];

function serializeNode(node: LayoutNode): SerializedGrid["root"] {
  return node.type === "leaf"
    ? { type: "leaf", size: node.size, data: { ...node.data, views: [...node.data.views] } }
    : { type: "branch", size: node.size, data: node.data.map(serializeNode) };
}

function serializeGrid(grid: LayoutGrid): SerializedGrid {
  const orientation: string = grid.orientation;
  return {
    root: serializeNode(grid.root),
    width: grid.width,
    height: grid.height,
    orientation: orientation as Orientation,
  };
}

function viewsOf(node: LayoutNode): ReadonlyArray<PanelId> {
  return node.type === "leaf" ? node.data.views : node.data.flatMap(viewsOf);
}

function serializeLayout(
  layout: StudioLayout,
  titles: Readonly<Record<PanelId, string>>,
): SerializedDockview {
  const panels: SerializedDockview["panels"] = {};
  for (const grid of [layout.grid, ...layout.floatingGroups.map((floating) => floating.grid)]) {
    for (const id of viewsOf(grid.root)) {
      panels[id] = {
        id,
        contentComponent: PANEL_COMPONENT,
        title: titles[id],
        renderer: "always",
        ...minimumOf(id),
      };
    }
  }
  return {
    grid: serializeGrid(layout.grid),
    panels,
    floatingGroups: layout.floatingGroups.map(({ grid, position }) => ({
      grid: serializeGrid(grid),
      position,
    })),
    ...(layout.activeGroup === null ? {} : { activeGroup: layout.activeGroup }),
  };
}

function fills(box: Size, container: Size): boolean {
  return (
    box.width >= container.width - FILL_TOLERANCE && box.height >= container.height - FILL_TOLERANCE
  );
}

/** Where a maximized Agent window returns to, or its default size when that is unknown. */
function agentWindow(previous: FloatingBox | null, container: Size): FloatingBox {
  if (previous) {
    const box = clampBox(previous, container, PANEL_MINIMUM);
    if (!fills(box, container)) return box;
  }
  const { floating } = PANEL_PLACEMENT.agent;
  const width = Math.min(floating.width, Math.round(container.width * 0.6));
  const height = Math.min(floating.height, Math.round(container.height * 0.6));
  const left = Math.round((container.width - width) / 2);
  return clampBox({ left, top: 56, width, height }, container, PANEL_MINIMUM);
}

function parsePanelRequest(event: Event): { id: PanelId; action: string } | null {
  const detail: unknown = event instanceof CustomEvent ? event.detail : null;
  if (typeof detail !== "object" || detail === null) return null;
  if (!("id" in detail) || !("action" in detail)) return null;
  const { id, action } = detail;
  return isPanelId(id) && typeof action === "string" ? { id, action } : null;
}

function placeFor(api: DockviewApi, id: PanelId): DockPlace {
  const { zone } = PANEL_PLACEMENT[id];
  const docked = api.groups.filter((group) => group.api.location.type === "grid");
  const findInZone = (wanted: typeof zone) =>
    docked.find(
      (group) =>
        group.panels.every((panel) => panel.id !== "chat") &&
        group.panels.some(
          (panel) =>
            panel.id !== id && isPanelId(panel.id) && PANEL_PLACEMENT[panel.id].zone === wanted,
        ),
    );
  if (id === "agent") {
    const chat = api.getPanel("chat");
    if (chat) return { group: chat.group, position: "center" };
  }
  if (zone === "center") {
    const left = findInZone("left");
    return left ? { group: left, position: "right" } : { position: "left" };
  }
  const sibling = findInZone(zone);
  if (sibling) return { group: sibling, position: "center" };
  if (zone !== "bottom") return { position: zone };
  const chat = docked.find((group) => group.panels.some((panel) => panel.id === "chat"));
  return chat ? { group: chat, position: "bottom" } : { position: "bottom" };
}

// Without a group, a panel's moveTo stays in the group it is already in.
function dockTarget(api: DockviewApi, id: PanelId) {
  const place = placeFor(api, id);
  return "group" in place
    ? place
    : { group: api.addGroup({ direction: ADD_DIRECTION[place.position] }) };
}

/** Owns the Dockview instance. React only renders its snapshots and forwards clicks. */
export function createStudioLayoutController(
  initialTitles: Readonly<Record<PanelId, string>>,
  storage: LayoutStorage | null = browserLayoutStorage(),
) {
  const hosts = createHosts();
  const listeners = new Set<() => void>();
  let snapshot: StudioSnapshot = {
    open: [],
    floating: [],
    mounted: [],
    maximized: [],
    saved: readSavedLayouts(storage),
  };
  let titles = initialTitles;
  let dock: DockviewApi | null = null;
  let agentRestore: FloatingBox | null = null;
  let loaded = false;
  let listening = false;
  let rearranging = false;
  let sizesBeforeDrag: SizeHint | null = null;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;

  const publish = (change: Partial<StudioSnapshot>) => {
    snapshot = { ...snapshot, ...change };
    for (const listener of listeners) listener();
  };

  const rememberSizes = (api: DockviewApi): SizeHint => {
    const grid = parseGrid(api.toJSON().grid);
    return grid ? sideSizes(grid) : () => undefined;
  };

  // Dockview evens out a row whenever a group joins or leaves it.
  const settle = (api: DockviewApi, hint: SizeHint) => {
    if (api.hasMaximizedGroup()) return;
    const grid = parseGrid(api.toJSON().grid);
    if (!grid) return;
    for (const { id, width, height } of groupSizes(fitGrid(grid, api.width, api.height, hint))) {
      api.getGroup(id)?.api.setSize({ width, height });
    }
  };

  const rearrange = (change: (api: DockviewApi) => void) => {
    if (!dock || !loaded) return;
    const api = dock;
    if (api.hasMaximizedGroup()) api.exitMaximizedGroup();
    const kept = rememberSizes(api);
    rearranging = true;
    try {
      change(api);
    } finally {
      rearranging = false;
    }
    settle(api, (leaf, axis) => kept(leaf, axis) ?? defaultSize(leaf, axis));
  };

  const load = (layout: StudioLayout): boolean => {
    if (!dock) return false;
    const fitted = fitLayout(layout, dock.width, dock.height);
    try {
      dock.fromJSON(serializeLayout(fitted, titles), { reuseExistingPanels: true });
      return true;
    } catch {
      return false;
    }
  };

  // A window stored while it filled the workspace has lost the size to restore to.
  const shrinkStoredAgent = (layout: StudioLayout, container: Size): StudioLayout => ({
    ...layout,
    floatingGroups: layout.floatingGroups.map((f) =>
      viewsOf(f.grid.root).includes("agent") && fills(f.position, layout.grid)
        ? { ...f, position: agentWindow(null, container) }
        : f,
    ),
  });

  const loadOrReset = (layout: StudioLayout | null) => {
    agentRestore = null;
    if (layout && dock && load(shrinkStoredAgent(layout, dock))) return;
    load(presetLayout("default"));
  };

  // Maximizing is temporary. Reopening a saved layout should restore the small window.
  const layoutForStorage = (): StudioLayout | null => {
    const layout = dock && loaded ? parseLayout(dock.toJSON()) : null;
    const position = agentRestore;
    if (!layout || !position) return layout;
    return {
      ...layout,
      floatingGroups: layout.floatingGroups.map((f) =>
        viewsOf(f.grid.root).includes("agent") ? { ...f, position } : f,
      ),
    };
  };

  const persist = () => {
    if (saveTimer !== null) clearTimeout(saveTimer);
    saveTimer = null;
    if (!dock || !loaded || !listening) return;
    const layout = layoutForStorage();
    if (layout) writeCurrentLayout(storage, layout);
  };

  // Measured rather than remembered, so the way back never depends on `agentRestore`. Reading
  // Dockview's JSON here would briefly leave a maximized grid group and report another change.
  const agentFills = (): boolean => {
    const agent = dock?.getPanel("agent");
    if (!dock || agent?.api.location.type !== "floating") return false;
    const frame = agent.group.element.closest<HTMLElement>(".dv-resize-container");
    return frame !== null && fills({ width: frame.offsetWidth, height: frame.offsetHeight }, dock);
  };

  const agentMaximized = () => agentRestore !== null || agentFills();

  const show = (id: PanelId) => {
    if (!dock || !loaded) return;
    // A maximized Agent window would cover the panel being asked for.
    if (agentMaximized() && dock.getPanel(id)?.group !== dock.getPanel("agent")?.group) {
      setAgentMaximized(false);
    }
    const existing = dock.getPanel(id);
    if (existing) {
      if (dock.hasMaximizedGroup() && !existing.api.isMaximized()) dock.exitMaximizedGroup();
      existing.api.setActive();
      return;
    }
    rearrange((api) => {
      const place = placeFor(api, id);
      const direction = ADD_DIRECTION[place.position];
      api.addPanel({
        id,
        component: PANEL_COMPONENT,
        title: titles[id],
        renderer: "always",
        ...minimumOf(id),
        position: "group" in place ? { referenceGroup: place.group, direction } : { direction },
      });
    });
  };

  const hide = (id: PanelId) => {
    if (id === "chat" || !dock?.getPanel(id)) return;
    rearrange((api) => api.getPanel(id)?.api.close());
  };

  const sync = () => {
    if (!dock || !loaded) return;
    const api = dock;
    if (!api.getPanel("chat")) {
      show("chat");
      return;
    }
    const open = PANEL_IDS.filter((id) => api.getPanel(id) !== undefined);
    const floating = open.filter((id) => api.getPanel(id)?.api.location.type === "floating");
    if (!floating.includes("agent")) agentRestore = null;
    const maximized = open.filter(
      (id) => api.getPanel(id)?.api.isMaximized() || (id === "agent" && agentMaximized()),
    );
    const openChanged = !sameIds(open, snapshot.open);
    if (
      openChanged ||
      !sameIds(floating, snapshot.floating) ||
      !sameIds(maximized, snapshot.maximized)
    ) {
      publish({ open, floating, maximized });
    }
    if (openChanged) {
      const detail: StudioVisibility = { ids: open };
      window.dispatchEvent(new CustomEvent(VISIBILITY_EVENT, { detail }));
    }
  };

  const float = (item: IDockviewPanel | DockviewGroupPanel, id: PanelId) => {
    rearrange((api) => {
      const { width, height } = PANEL_PLACEMENT[id].floating;
      const step = snapshot.floating.length * 28;
      const box = clampBox(
        { left: (api.width - width) / 2 + step, top: 56 + step, width, height },
        { width: api.width, height: api.height },
      );
      api.addFloatingGroup(item, {
        x: Math.round(box.left),
        y: Math.round(box.top),
        width: box.width,
        height: box.height,
      });
    });
  };

  const dockPanel = (id: PanelId) => {
    const panel = dock?.getPanel(id);
    if (panel?.api.location.type !== "floating") return;
    rearrange((api) => panel.api.moveTo(dockTarget(api, id)));
  };

  // Dockview's maximize only handles the main grid. Resize the floating
  // Agent window in place in the saved geometry, reusing its panel hosts.
  // Returns whether the window ended up in the requested state.
  const setAgentMaximized = (maximize: boolean): boolean => {
    if (!dock) return false;
    const layout = parseLayout(dock.toJSON());
    const target = layout?.floatingGroups.find((f) => viewsOf(f.grid.root).includes("agent"));
    if (!layout || !target) return false;
    const previous = agentRestore;
    const { width, height } = dock;
    const position = maximize
      ? { left: 0, top: 0, width, height }
      : agentWindow(previous, { width, height });
    agentRestore = maximize ? (previous ?? target.position) : null;
    const resized = load({
      ...layout,
      floatingGroups: layout.floatingGroups.map((f) => (f === target ? { ...f, position } : f)),
    });
    if (!resized) {
      agentRestore = previous;
      load(layout);
    }
    // No smaller window fits a tiny workspace, so a tab beside chat is the way out.
    if (!maximize && agentFills()) {
      agentRestore = null;
      dockPanel("agent");
    }
    dock.getPanel("agent")?.api.setActive();
    sync();
    return maximize ? resized : !agentMaximized();
  };

  const loadInitial = () => {
    loaded = true;
    loadOrReset(readCurrentLayout(storage));
  };

  return {
    hosts,
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    connect(api: DockviewApi) {
      dock = api;
      loaded = false;
      api.onDidLayoutChange(() => {
        sync();
        if (saveTimer !== null) clearTimeout(saveTimer);
        saveTimer = setTimeout(persist, SAVE_DELAY_MS);
      });
      api.onWillMutateLayout(({ kind }) => {
        const wholeLayout = kind === "load" || kind === "clear" || kind === "maximize";
        sizesBeforeDrag = rearranging || wholeLayout ? null : rememberSizes(api);
      });
      api.onDidMutateLayout(() => {
        const sizes = sizesBeforeDrag;
        sizesBeforeDrag = null;
        if (sizes) settle(api, sizes);
      });
      if (api.width > 0 && api.height > 0) loadInitial();
    },

    /** Attaches window events. Returns the detach, which also writes a pending change. */
    listen() {
      listening = true;
      const onPanel = (event: Event) => {
        const request = parsePanelRequest(event);
        if (!request) return;
        const { id, action } = request;
        if (action === "show") show(id);
        else if (action === "hide") hide(id);
        else if (action === "toggle") {
          if (id !== "chat" && dock?.getPanel(id)) hide(id);
          else show(id);
        }
      };
      const flush = () => {
        if (saveTimer !== null) persist();
      };
      window.addEventListener(PANEL_EVENT, onPanel);
      window.addEventListener("pagehide", flush);
      return () => {
        window.removeEventListener(PANEL_EVENT, onPanel);
        window.removeEventListener("pagehide", flush);
        flush();
        listening = false;
      };
    },

    /** Moves the panel's permanent host into a Dockview slot. Chat content stays mounted after. */
    mount(id: PanelId, slot: HTMLElement) {
      const host = hosts[id];
      const focused = host.contains(document.activeElement) ? document.activeElement : null;
      slot.append(host);
      if (focused instanceof HTMLElement && document.activeElement !== focused) {
        focused.focus({ preventScroll: true });
      }
      if (!snapshot.mounted.includes(id)) publish({ mounted: [...snapshot.mounted, id] });
      return () => {
        if (host.parentElement !== slot) return;
        host.remove();
        if (id !== "chat") {
          publish({ mounted: snapshot.mounted.filter((mounted) => mounted !== id) });
        }
      };
    },

    resize(width: number, height: number) {
      if (!dock || width <= 0 || height <= 0) return;
      const api = dock;
      if (!loaded) {
        api.layout(width, height);
        loadInitial();
        return;
      }
      if (width === api.width && height === api.height) return;
      const kept = api.hasMaximizedGroup() ? null : rememberSizes(api);
      api.layout(width, height);
      if (kept) settle(api, kept);
      if (agentRestore) setAgentMaximized(true);
      else sync();
    },

    setTitles(next: Readonly<Record<PanelId, string>>) {
      titles = next;
      for (const id of PANEL_IDS) {
        const panel = dock?.getPanel(id);
        if (panel && panel.title !== next[id]) panel.api.setTitle(next[id]);
      }
    },

    show,
    hide,

    floatPanel(id: PanelId) {
      const panel = dock?.getPanel(id);
      if (panel && panel.api.location.type === "grid") float(panel, id);
    },

    dockPanel,

    /** Floats or docks a whole tab group, led by `id`. */
    toggleGroupFloating(group: DockviewGroupPanel, id: PanelId) {
      if (id === "agent" && group.api.location.type === "grid") {
        const panel = dock?.getPanel(id);
        if (panel) float(panel, id);
        return;
      }
      const lead = group.panels.some((panel) => panel.id === "chat") ? "chat" : id;
      if (group.api.location.type === "floating") {
        rearrange((api) => group.api.moveTo(dockTarget(api, lead)));
      } else {
        float(group, lead);
      }
    },

    toggleMaximized(id: PanelId) {
      const panel = dock?.getPanel(id);
      if (!panel) return;
      if (id === "agent" && panel.api.location.type === "floating") {
        setAgentMaximized(!agentMaximized());
        return;
      }
      if (panel.api.isMaximized()) panel.api.exitMaximized();
      else panel.api.maximize();
    },

    /** Leaves the maximized state, if any. False when there was nothing to restore. */
    restore(): boolean {
      if (agentMaximized() && setAgentMaximized(false)) return true;
      if (!dock?.hasMaximizedGroup()) return false;
      dock.exitMaximizedGroup();
      return true;
    },

    applyPreset(preset: LayoutPreset) {
      loadOrReset(presetLayout(preset));
    },

    applySaved(id: string) {
      const saved = snapshot.saved.find((layout) => layout.id === id);
      if (saved) loadOrReset(saved.layout);
    },

    /** False when the browser refused to store it. Saving under a taken name replaces it. */
    saveLayout(rawName: string): boolean {
      const name = normalizeLayoutName(rawName);
      const layout = layoutForStorage();
      if (!layout || name === "") return false;
      const stored = readSavedLayouts(storage);
      const existing = findLayoutByName(stored, name);
      const saved = existing
        ? stored.map((entry) => (entry.id === existing.id ? { ...entry, name, layout } : entry))
        : [...stored, { id: randomUUID(), name, layout }];
      if (!writeSavedLayouts(storage, saved)) return false;
      publish({ saved });
      return true;
    },

    deleteSaved(id: string) {
      const saved = readSavedLayouts(storage).filter((layout) => layout.id !== id);
      if (writeSavedLayouts(storage, saved)) publish({ saved });
    },
  };
}

export type StudioLayoutController = ReturnType<typeof createStudioLayoutController>;
