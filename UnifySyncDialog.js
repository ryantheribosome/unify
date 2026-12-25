(() => {
  if (window !== window.top || location.hostname !== '127.0.0.1') return
  // Adds the Sync button to the window caption, and the dialog that asks before anything changes.
  const bridge = window.chrome.webview
  let nextId = 0
  const pending = new Map()
  bridge.addEventListener('message', ({data}) => {
    const reply = /^unify:sync:(\d+):(\{.*\})$/s.exec(data)
    if (!reply) return
    const settle = pending.get(Number(reply[1]))
    pending.delete(Number(reply[1]))
    let value
    try { value = JSON.parse(reply[2]) } catch { value = {error: 'failed'} }
    settle?.(value)
  })
  const ask = action => new Promise(resolve => {
    const id = ++nextId
    pending.set(id, resolve)
    bridge.postMessage('unify:sync:' + id + ':' + action)
  })
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  const count = (n, one, many = one + 's') => n + ' ' + (n === 1 ? one : many)
  const problems = {
    busy: 'Another sync step is still running. Try again in a moment.',
    profile: 'Unify has no saved projects or chats yet.',
    chat: 'This chat or its folder is no longer available.',
    project: 'This project folder is no longer available.',
    claude: 'Claude Code was not found on this PC.',
    sdk: 'Part of Unify is missing. Reinstall Unify, then sync again.',
    handover: 'Claude did not take this chat. It may still be open in Unify, or the Claude desktop app may need a sign-in.',
    link: 'Windows could not open the app.',
    timeout: 'This took too long and was stopped. Sync again to carry on.',
  }
  const explain = error => problems[error] ?? 'Something went wrong. Nothing was removed. Try again.'

  // Text is always set as text, so a chat title can never become markup.
  function make(tag, props = {}, ...children) {
    const node = document.createElement(tag)
    for (const [key, value] of Object.entries(props)) {
      if (key in node) node[key] = value
      else node.setAttribute(key, value)
    }
    node.append(...children.filter(child => child !== null && child !== undefined && child !== ''))
    return node
  }

  const host = make('div', {id: 'unify-sync'})
  const root = host.attachShadow({mode: 'open'})
  const style = make('style', {textContent: `
    dialog { width: min(35rem, calc(100vw - 2rem)); max-height: min(42rem, calc(100vh - 5rem)); box-sizing: border-box;
      padding: 1.25rem; overflow: hidden; border: 1px solid var(--border, #555); border-radius: .75rem;
      background: var(--popover, #1d2025); color: var(--popover-foreground, #fff); font-size: .875rem; line-height: 1.5;
      app-region: no-drag; }
    dialog[open] { display: flex; flex-direction: column; }
    #body { flex: 1; min-height: 0; overflow: auto; padding-right: .25rem; }
    #body:focus-visible { outline: none; }
    dialog::backdrop { background: rgb(0 0 0 / .45); }
    h2 { margin: 0 0 .5rem; font-size: 1.05rem; font-weight: 600; }
    h3 { margin: 1.1rem 0 .25rem; font-size: .9rem; font-weight: 600; }
    p { margin: .35rem 0; }
    ul { margin: .5rem 0; padding: 0; list-style: none; border: 1px solid var(--border, #555); border-radius: .5rem;
      max-height: 14rem; overflow: auto; }
    li { display: flex; align-items: center; gap: .75rem; padding: .45rem .6rem; }
    li + li { border-top: 1px solid var(--border, #555); }
    li > div { flex: 1; min-width: 0; }
    .name, .quiet { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .quiet, .note { color: var(--muted-foreground, #aaa); }
    .quiet { font-size: .78rem; }
    .problem { white-space: normal; }
    .actions { display: flex; flex-wrap: wrap; justify-content: end; gap: .5rem; margin-top: 1.1rem; }
    button { font: inherit; font-weight: 500; min-height: 2rem; padding: 0 .8rem; border-radius: .4rem; cursor: pointer;
      border: 1px solid var(--border, #555); background: transparent; color: inherit; white-space: nowrap; }
    button.main { background: var(--foreground, #fff); color: var(--background, #111); border-color: transparent; }
    button:hover:not(:disabled) { opacity: .82; }
    button:disabled { opacity: .5; cursor: default; }
    button:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
  `})
  const title = make('h2', {id: 'title', textContent: 'Sync with Codex and Claude Code'})
  const body = make('div', {id: 'body'})
  const live = make('p', {role: 'status', className: 'note'})
  const actions = make('div', {className: 'actions'})
  const dialog = make('dialog', {'aria-labelledby': 'title'}, title, body, live, actions)
  dialog.dataset.state = 'closed'
  root.append(style, dialog)
  // Unify's own shortcuts must not react to keys pressed here.
  for (const type of ['keydown', 'keyup', 'keypress']) host.addEventListener(type, event => event.stopPropagation())

  const button = make('button', {type: 'button', title: 'Sync with Codex and Claude Code'})
  button.dataset.unifySync = ''
  button.setAttribute('aria-haspopup', 'dialog')
  button.innerHTML = '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11A8 8 0 0 0 5.6 6.4L3 9M3 4v5h5M4 13a8 8 0 0 0 14.4 4.6L21 15M21 20v-5h-5"/></svg><span></span>'
  const label = button.querySelector('span')
  label.textContent = 'Sync'
  const buttonStyle = make('style', {textContent: `
    #unify-caption button[data-unify-sync] { display: flex; align-items: center; justify-content: center; gap: .35rem;
      width: 5.2rem; font-size: .75rem; cursor: pointer; }
    #unify-caption button[data-unify-sync][aria-busy=true] svg { animation: unify-sync-turn 1.2s linear infinite; }
    @keyframes unify-sync-turn { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) { #unify-caption button[data-unify-sync] svg { animation: none !important; } }
  `})

  let working = false, adding = false
  function show(state, content, controls, status = '') {
    dialog.dataset.state = state
    body.replaceChildren(...content.filter(Boolean))
    actions.replaceChildren(...controls)
    live.textContent = status
  }
  const line = (text, className = '') => text ? make('p', {textContent: text, className}) : null
  const control = (text, onclick, main = false) => make('button', {type: 'button', textContent: text, onclick, className: main ? 'main' : ''})
  const close = () => dialog.close()
  function busy(on) {
    working = on
    button.setAttribute('aria-busy', String(on))
    label.textContent = on ? 'Syncing' : 'Sync'
  }
  function left(skipped = {}) {
    return [
      skipped.working && count(skipped.working, 'chat is', 'chats are') + (skipped.working === 1 ? ' still working. Sync again when it finishes.' : ' still working. Sync again when they finish.'),
      skipped.otherProfiles && count(skipped.otherProfiles, 'chat uses', 'chats use') + ' a separate Codex or Claude profile, which these apps do not show.',
      skipped.otherAssistants && count(skipped.otherAssistants, 'chat', 'chats') + ' with other assistants will stay in Unify only.',
    ].filter(Boolean).map(text => line(text, 'note'))
  }

  async function check() {
    show('checking', [line('Looking for new projects and chats.')], [control('Cancel', close)])
    const reply = await ask('preview')
    if (dialog.dataset.state !== 'checking') return
    if (!reply.preview) return show('failed', [line(explain(reply.error))], [control('Close', close), control('Try again', check, true)])
    const {projects, codex, claude, skipped} = reply.preview, fresh = projects + codex + claude
    show('ready', [
      line(fresh ? 'New or renamed since the last sync: ' + count(projects, 'project') + ', ' + count(codex, 'Codex chat') + ' and ' + count(claude, 'Claude chat') + '.'
        : 'Nothing new since the last sync.'),
      line('Codex gets your projects and the names of your Codex chats. Claude Code gets the names of your Claude chats. Then you can add new chats to the Claude desktop app.'),
      line('Names you chose in either app stay as they are. Nothing is deleted, and no messages are sent.', 'note'),
      ...left(skipped),
    ], [control('Cancel', close), control(fresh ? 'Sync now' : 'Sync anyway', sync, true)])
    actions.lastChild.focus()
  }

  async function sync() {
    busy(true)
    show('syncing', [line('Updating Codex and Claude Code.')], [control('Hide', close)], 'This can take a minute. You can hide this window and keep working.')
    const reply = await ask('apply')
    busy(false)
    if (!reply.result) show('failed', [line(explain(reply.error))], [control('Close', close), control('Try again', sync, true)])
    else finish(reply.result)
    // Whoever hid the window still learns that it finished.
    if (!dialog.open) label.textContent = 'Synced'
  }

  function codexLines({state, projects, chats, latest}) {
    if (state === 'unavailable') return [line('Codex was not updated. Install it and sign in, then sync again.')]
    const failed = projects.failed + chats.failed
    return [
      state === 'interrupted' ? line('Codex stopped before the update finished. Sync again to carry on.') : null,
      line('Added ' + count(projects.added, 'project') + ' and updated ' + count(chats.updated, 'chat') + '.'),
      projects.unsupported ? line('This Codex version cannot receive projects. Update Codex, then sync again.') : null,
      failed ? line(count(failed, 'item') + ' could not be updated. Sync again later.') : null,
      projects.removed ? line(count(projects.removed, 'project') + ' you removed in Codex stayed removed.', 'note') : null,
      ...notes(chats),
      line('If Codex is already open, restart it to see the changes.', 'note'),
      latest ? opener('Open latest chat in Codex', 'codex:' + latest) : null,
    ]
  }
  const notes = chats => [
    chats.kept ? line(count(chats.kept, 'chat keeps', 'chats keep') + ' the name you gave in the app.', 'note') : null,
    chats.archived ? line(count(chats.archived, 'chat is', 'chats are') + ' archived in the app and stayed that way.', 'note') : null,
    chats.missing ? line(count(chats.missing, 'chat has', 'chats have') + ' no saved history in the app and can only be read in Unify.', 'note') : null,
  ]
  function opener(text, action) {
    const node = control(text, async () => {
      node.disabled = true
      const reply = await ask(action)
      node.disabled = false
      live.textContent = reply.opened ? '' : explain(reply.error)
    })
    return node
  }

  // One row for each item that the user adds. A row stays usable, because Claude may ask about its folder first.
  function row(name, detail, text, after, action, succeeded) {
    const note = make('div', {className: 'quiet', textContent: detail})
    const run = control(text, () => add())
    run.setAttribute('aria-label', text + ' ' + name)
    async function add() {
      run.disabled = true
      const reply = await ask(action)
      run.disabled = false
      const ok = succeeded(reply)
      note.textContent = ok ? after : explain(reply.error)
      note.classList.toggle('problem', !ok)
      if (ok) { run.textContent = 'Again'; run.setAttribute('aria-label', 'Again ' + name); item.dataset.done = '' }
      return ok
    }
    const item = make('li', {}, make('div', {}, make('div', {className: 'name', textContent: name, title: name}), note), run)
    return {item, add}
  }
  function desktopPart({desktop, desktopMore}) {
    if (!desktop.length) return []
    const rows = desktop.map(chat => row(chat.title, chat.project, 'Add', 'Sent to Claude', 'desktop:' + chat.id, reply => reply.added === true))
    const all = control(desktop.length === 1 ? 'Add chat' : 'Add all ' + desktop.length, async () => {
      adding = !adding
      if (!adding) return
      let failures = 0
      all.textContent = 'Stop adding'
      for (const {item, add} of rows) {
        if (!adding || !dialog.open || failures > 1) break
        if ('done' in item.dataset) continue
        item.scrollIntoView({block: 'nearest'})
        failures = await add() ? 0 : failures + 1
        // Claude opens one chat at a time.
        await wait(3000)
      }
      adding = false
      all.textContent = 'Add the rest'
      all.hidden = rows.every(({item}) => 'done' in item.dataset)
      if (failures > 1) live.textContent = 'Stopped because Claude did not take two chats in a row.'
    })
    return [
      make('h3', {textContent: 'Add to the Claude desktop app'}),
      line('Its sidebar shows a chat only after Claude opens it once. Claude may ask you to trust a folder. If a chat is missing afterward, choose Again.'),
      make('ul', {}, ...rows.map(x => x.item)),
      desktopMore ? line(count(desktopMore, 'more chat') + ' will be offered at the next sync.', 'note') : null,
      all,
    ]
  }
  function projectPart({projects, projectsMore}) {
    if (!projects.length) return []
    return [
      make('h3', {textContent: 'Projects without a Claude chat'}),
      line('Claude Code lists a project after its first chat. Open one to start that chat in the Claude desktop app.'),
      make('ul', {}, ...projects.map(p => row(p.name, '', 'Open', 'Opened in Claude', 'project:' + p.id, reply => reply.opened === true).item)),
      projectsMore ? line(count(projectsMore, 'more project') + ' will be offered at the next sync.', 'note') : null,
    ]
  }
  function finish({codex, claude, skipped}) {
    const claudeLines = claude.state === 'unavailable'
      ? [line('Claude Code was not updated. Check that Claude Code is set up and Unify is fully installed, then sync again.')]
      : [
        line('Updated ' + count(claude.chats.updated, 'chat') + '. Your chats are in the resume list for their folder.'),
        claude.chats.failed ? line(count(claude.chats.failed, 'chat') + ' could not be updated. Sync again later.') : null,
        ...notes(claude.chats),
      ]
    const partial = codex.state !== 'updated' || claude.state !== 'updated' || codex.projects.failed + codex.chats.failed + claude.chats.failed > 0 || codex.projects.unsupported
    show('done', [
      make('h3', {textContent: 'Codex'}), ...codexLines(codex),
      make('h3', {textContent: 'Claude Code'}), ...claudeLines,
      ...desktopPart(claude), ...projectPart(claude), ...left(skipped),
    ], [control('Done', close, true)], partial ? 'Sync finished with some items left.' : 'Sync finished.')
  }

  dialog.addEventListener('close', () => {
    adding = false
    if (!working) dialog.dataset.state = 'closed'
  })
  button.onclick = () => {
    if (dialog.open) return
    dialog.showModal()
    if (working) return
    // A result that arrived while the window was hidden is shown once before a new check.
    if (label.textContent === 'Synced') { label.textContent = 'Sync'; return }
    check()
  }
  document.addEventListener('DOMContentLoaded', () => {
    document.head.append(buttonStyle)
    document.querySelector('#unify-caption').prepend(button)
    document.body.append(host)
  }, {once: true})
})()
