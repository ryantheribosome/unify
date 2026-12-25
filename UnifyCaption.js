(() => {
  if (window !== window.top || location.hostname !== '127.0.0.1') return
  const bridge = window.chrome.webview
  // Markdown already renders file links. Let its normal click handler run for files.
  let nextId = 0
  const pending = new Map()
  document.addEventListener('click', event => {
    if (!event.isTrusted || event.button || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
    const link = event.target.closest?.('.chat-markdown a[href], .chat-markdown button[data-markdown-copy]')
    if (!link || link.closest('[contenteditable=true]')) return
    const raw = link.getAttribute('href') ?? link.dataset.markdownCopy
    let path = raw
    if (!/^[a-z]:[\\/]/i.test(raw)) {
      const match = folderLinks(raw)[0]
      if (!match || match.start !== 0 || match.end !== raw.length) return
      path = match.path
    }
    const id = ++nextId
    bridge.postMessage('unify:folder:' + id + ':' + path)
    event.preventDefault()
    event.stopImmediatePropagation()
    const timer = setTimeout(() => pending.delete(id), 30000)
    pending.set(id, result => {
      clearTimeout(timer)
      if (result === 'pass' && link.isConnected &&
          (link.getAttribute('href') ?? link.dataset.markdownCopy) === raw) link.click()
      if (result === 'failed') window.alert('Windows could not open this folder.')
    })
  }, true)
  bridge.addEventListener('message', ({data}) => {
    const reply = /^unify:folder:(\d+):(pass|opened|failed)$/.exec(data)
    if (!reply) return
    const id = Number(reply[1])
    pending.get(id)?.(reply[2])
    pending.delete(id)
  })
  const bar = document.createElement('div')
  bar.id = 'unify-caption'
  const style = document.createElement('style')
  style.textContent = `
    #unify-caption { position: fixed; inset: 0 0 auto; display: flex; justify-content: end;
      height: 2rem; background: var(--background, #17191d); color: var(--foreground, white);
      z-index: 45; app-region: drag; user-select: none; }
    #unify-caption button { width: 2.8rem; display: grid; place-items: center;
      border: none; background: transparent; color: inherit; app-region: no-drag; }
    #unify-caption button:hover { background: color-mix(in srgb,currentColor 10%,transparent); }
    #unify-caption button[data-window=close]:hover { background: #c42b1c; color: white; }
    #unify-caption button:focus-visible { outline: 1px solid currentColor; outline-offset: -3px; }
    body:has([data-unify-toolbar]) #unify-caption { left: auto; height: calc(2rem - 1px); }
    [data-unify-toolbar] { app-region: drag; padding-right: 14rem !important; user-select: none; }
    [data-unify-toolbar] button { app-region: no-drag; }
    body:not(:has([data-unify-toolbar])) { box-sizing: border-box; padding-top: 2rem; }
    body:not(:has([data-unify-toolbar])) #root { height: calc(100dvh - 2rem) !important; }
  `
  function control(action, name, icon) {
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.window = action
    button.onclick = () => bridge.postMessage('unify:' + action)
    bar.append(button)
    const update = (label, path) => {
      button.setAttribute('aria-label', label)
      button.title = label
      button.innerHTML = '<svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor"><path d="' + path + '"/></svg>'
    }
    update(name, icon)
    return update
  }
  control('minimize', 'Minimize window', 'M1 6.5H11')
  const square = 'M1.5 1.5H10.5V10.5H1.5Z'
  const maximize = control('maximize', 'Maximize window', square)
  control('close', 'Close window', 'M1 1L11 11M11 1L1 11')
  bridge.addEventListener('message', ({data}) => {
    if (data === 'maximized') maximize('Restore window', 'M1.5 3.5H8.5V10.5H1.5ZM3.5 3V1.5H10.5V8.5H9')
    if (data === 'normal') maximize('Maximize window', square)
  })
  document.addEventListener('DOMContentLoaded', () => {
    document.head.append(style)
    document.body.append(bar)
  }, {once: true})
})()
