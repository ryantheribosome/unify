import { expect, it } from "vite-plus/test";

import { recentlyCompleted } from "./recentlyCompleted";

const NOW = Date.parse("2030-06-15T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const WEEK = 7 * 24 * HOUR;

interface Row {
  id: string;
  key: string;
  completedAt: string | null | undefined;
  lastVisitedAt: string | null | undefined;
  eligible: boolean;
}

const ago = (ms: number) => new Date(NOW - ms).toISOString();

const row = (id: string, overrides: Partial<Row> = {}): Row => ({
  id,
  key: id,
  completedAt: ago(HOUR),
  lastVisitedAt: null,
  eligible: true,
  ...overrides,
});

const ids = (rows: readonly Row[], now = NOW) =>
  recentlyCompleted(rows, now, (thread) => thread).map((thread) => thread.id);

it("orders completions newest first without mutating the input", () => {
  const rows = [
    row("old", { completedAt: ago(3 * HOUR) }),
    row("new", { completedAt: ago(HOUR) }),
    row("middle", { completedAt: ago(2 * HOUR) }),
  ];
  expect(ids(rows)).toEqual(["new", "middle", "old"]);
  expect(rows.map((thread) => thread.id)).toEqual(["old", "new", "middle"]);
});

it("compares instants rather than timestamp text across offsets", () => {
  expect(
    ids([
      row("earlier", { completedAt: "2030-06-15T12:30:00+02:00" }),
      row("later", { completedAt: "2030-06-15T11:00:00Z" }),
    ]),
  ).toEqual(["later", "earlier"]);
});

it("includes both ends of the seven day window and nothing outside it", () => {
  expect(
    ids([
      row("now", { completedAt: ago(0) }),
      row("future", { completedAt: ago(-1) }),
      row("limit", { completedAt: ago(WEEK) }),
      row("expired", { completedAt: ago(WEEK + 1) }),
    ]),
  ).toEqual(["now", "limit"]);
});

it("drops ineligible threads", () => {
  expect(ids([row("failed", { eligible: false }), row("ok")])).toEqual(["ok"]);
});

it("drops missing and invalid completion timestamps", () => {
  const invalid = [
    null,
    undefined,
    "",
    "not a date",
    "2030-06-15",
    "2030-06-15T11:00:00",
    "June 15, 2030 11:00 UTC",
    "2030-13-01T00:00:00Z",
    "2030-06-15T25:00:00Z",
  ];
  expect(ids(invalid.map((completedAt, i) => row(`bad-${i}`, { completedAt })))).toEqual([]);
});

it("rejects an impossible calendar day instead of rolling it over", () => {
  const now = Date.parse("2030-03-03T00:00:00Z");
  expect(ids([row("feb-30", { completedAt: "2030-02-30T00:00:00Z" })], now)).toEqual([]);
});

it("returns nothing when the current time is invalid", () => {
  expect(ids([row("any")], Number.NaN)).toEqual([]);
});

it("keeps only threads not visited since completion", () => {
  expect(
    ids([
      row("never", { lastVisitedAt: undefined }),
      row("before", { lastVisitedAt: ago(HOUR + 1) }),
      row("same-instant", { lastVisitedAt: ago(HOUR) }),
      row("after", { lastVisitedAt: ago(HOUR - 1) }),
      row("unreadable", { lastVisitedAt: "not a date" }),
    ]),
  ).toEqual(["never", "before", "unreadable"]);
});

it("keeps the newest thread per key regardless of input order", () => {
  const older = row("older", { key: "shared", completedAt: ago(3 * HOUR) });
  const newer = row("newer", { key: "shared", completedAt: ago(HOUR) });
  const other = row("other", { completedAt: ago(2 * HOUR) });
  expect(ids([older, other, newer])).toEqual(["newer", "other"]);
  expect(ids([newer, other, older])).toEqual(["newer", "other"]);
});

it("returns every match without a row limit", () => {
  const rows = Array.from({ length: 500 }, (_, i) =>
    row(`thread-${i}`, { completedAt: ago(i * 1000) }),
  );
  expect(ids(rows)).toEqual(rows.map((thread) => thread.id));
});
