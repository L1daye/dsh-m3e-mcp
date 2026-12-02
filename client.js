// dsh-m3e-mcp — Client half.
//
// 输入框左侧一颗开关（"m3e 开启 6/6 ▾"），两档：关闭 / 开启。
// 关闭 = 官方的 mcp__m3e__* 全部从注册表摘掉、子进程也停掉，省上下文也省内存。
// 它只跟自己那条路由说话（/m3e/api/surface），不碰别的 DOM。
window.__ModuleLoader__.load({
  id: 'dsh-m3e-mcp',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const TOKEN_ROUTE = '/m3e/api/token'
    const SURFACE_ROUTE = '/m3e/api/surface'
    // 两个窗口共用一个 bridge.json：一个窗口切了档，另一个不该等 20 秒轮询才发现。
    const CHANNEL = typeof BroadcastChannel === 'function' ? new BroadcastChannel('dsh-m3e-mcp') : null

    let tokenPromise = null
    function fetchToken() {
      if (!tokenPromise) {
        tokenPromise = fetch(TOKEN_ROUTE, { headers: { accept: 'application/json' }, credentials: 'same-origin' })
          .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`token route HTTP ${response.status}`))))
          .then((body) => {
            if (!body || typeof body.token !== 'string' || body.token.length < 16) throw new Error('token route returned no token')
            return body.token
          })
          .catch((error) => { tokenPromise = null; throw error })
      }
      return tokenPromise
    }
    function apiFetch(pathname, options = {}) {
      const request = (token) => fetch(pathname, {
        ...options,
        credentials: 'same-origin',
        headers: { accept: 'application/json', ...(options.headers || {}), authorization: `Bearer ${token}` },
      })
      return fetchToken().then(request).then((response) => {
        if (response.status !== 401) return response
        tokenPromise = null
        return fetchToken().then(request)
      })
    }
    const getJson = (pathname) => apiFetch(pathname).then((response) => response.json())
    const postJson = (pathname, body) => apiFetch(pathname, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body || {}),
    }).then((response) => response.json())

    const TIERS = [['off', '关闭'], ['on', '开启']]
    const labelOf = (tier) => { const found = TIERS.find((x) => x[0] === tier); return found ? found[1] : tier }

    function Chip() {
      try { return ChipInner() } catch (error) {
        return h('span', { style: { fontSize: '11px', color: '#e06060' } }, 'm3e: ' + String(error && error.message ? error.message : error))
      }
    }

    function ChipInner() {
      const [state, setState] = React.useState(null)
      const [open, setOpen] = React.useState(false)
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState(null)
      const [note, setNote] = React.useState(null)
      // 失败要说出来、8 秒后自己退场；别像早先那样 .catch(() => {}) 吞掉，让界面停在旧档装作没事。
      React.useEffect(() => {
        if (!error) return undefined
        const timer = setTimeout(() => setError(null), 8000)
        return () => clearTimeout(timer)
      }, [error])
      React.useEffect(() => {
        if (!note) return undefined
        const timer = setTimeout(() => setNote(null), 6000)
        return () => clearTimeout(timer)
      }, [note])
      const load = React.useCallback(() => {
        getJson(SURFACE_ROUTE).then((next) => { setState(next); setError(null) }).catch(() => setState({ surface: 'unknown' }))
      }, [])
      React.useEffect(() => {
        load()
        const timer = setInterval(load, 20_000)
        if (CHANNEL) CHANNEL.onmessage = () => load()
        return () => { clearInterval(timer); if (CHANNEL) CHANNEL.onmessage = null }
      }, [load])
      const surface = state && state.surface ? state.surface : 'on'
      const tools = state && (state.mcpTools || state.mcp) ? (state.mcpTools || state.mcp) : null
      const pick = (tier) => {
        if (busy || tier === surface) { setOpen(false); return }
        setBusy(true)
        setError(null)
        postJson(SURFACE_ROUTE, { surface: tier })
          .then((next) => {
            if (!next || next.ok !== true) throw new Error((next && next.error) || '切档失败')
            const applied = next.mcpTools || next
            if (tier === 'on' && applied && applied.running === false) throw new Error(next.error || 'server 没起来')
            setState(next)
            if (CHANNEL) CHANNEL.postMessage({ surface: next.surface })
          })
          .catch((thrown) => { setError(String(thrown && thrown.message ? thrown.message : thrown)); load() })
          .finally(() => { setBusy(false); setOpen(false) })
      }
      const runSelfCheck = () => {
        setError(null); setNote(null); setBusy(true)
        postJson('/m3e/api/selfcheck', {})
          .then((r) => setNote(`自检：${r.ok ? '通过' : '失败'}（${r.phase}，${r.ms}ms）${r.error ? ` · ${r.error}` : ''}`))
          .catch((thrown) => setError(String(thrown && thrown.message ? thrown.message : thrown)))
          .finally(() => setBusy(false))
      }
      const openStudio = () => {
        setError(null); setNote(null)
        const open = (r) => {
          if (!r || r.reachable !== true) throw new Error(r && r.error ? r.error : 'Studio 起不来：检查 studioDir / studioAutostart')
          window.open(r.url, '_blank', 'noopener')
          setNote(`已打开 ${r.url}${r.managed ? '（由桥拉起）' : ''}`)
        }
        // 先问状态；不可达就让宿主当场起来（?start=1），起好了再开新标签页。
        getJson('/m3e/api/studio')
          .then((r) => (r && r.reachable === true ? r : getJson('/m3e/api/studio?start=1')))
          .then(open)
          .catch((thrown) => setError(String(thrown && thrown.message ? thrown.message : thrown)))
      }
      const runUpdate = () => {
        setError(null); setNote(null); setBusy(true)
        postJson('/m3e/api/update', {})
          .then((r) => {
            if (!r.ok) throw new Error(r.error || 'update check failed')
            setNote(`${r.current} → ${r.latest}${r.upToDate ? '（已是最新）' : '（有更新）'}`)
          })
          .catch((thrown) => setError(String(thrown && thrown.message ? thrown.message : thrown)))
          .finally(() => setBusy(false))
      }
      return h('div', { className: 'dsh-m3e-chip-wrap' },
        h('button', {
          type: 'button',
          className: `dsh-m3e-chip${surface === 'off' ? ' is-off' : ' is-on'}${open ? ' is-open' : ''}${error ? ' is-error' : ''}`,
          title: error ? `m3e：${error}` : 'm3e：官方的 mcp__m3e__* 工具要不要挂进这轮对话。关闭会停掉子进程，省上下文。',
          onClick: () => setOpen((value) => !value),
        },
        h('span', { className: 'dsh-m3e-dot', 'aria-hidden': 'true' }),
        h('span', { className: 'dsh-m3e-label' }, 'm3e'),
        h('span', { className: 'dsh-m3e-tier' }, busy ? '切换中' : error ? '失败' : labelOf(surface)),
        tools ? h('span', { className: 'dsh-m3e-count' }, `${tools.visible}/${tools.total}`) : null,
        h('span', { className: `dsh-m3e-caret${open ? ' is-open' : ''}`, 'aria-hidden': 'true' }, '▾')),
        open ? h('div', { className: 'dsh-m3e-menu' },
          TIERS.map(([tier, label]) => h('button', {
            key: tier,
            type: 'button',
            className: `dsh-m3e-item${tier === surface ? ' is-on' : ''}`,
            onClick: () => pick(tier),
          }, label)),
          h('div', { className: 'dsh-m3e-sep' }),
          h('button', { type: 'button', className: 'dsh-m3e-item', disabled: busy, onClick: runSelfCheck }, '自检'),
          h('button', { type: 'button', className: 'dsh-m3e-item', disabled: busy, onClick: runUpdate }, '检查更新'),
          h('button', { type: 'button', className: 'dsh-m3e-item', disabled: busy, onClick: openStudio }, '打开 Studio'),
          error ? h('div', { className: 'dsh-m3e-error' }, error) : null,
          !error && note ? h('div', { className: 'dsh-m3e-note' }, note) : null) : null)
    }

    const css = `
.dsh-m3e-chip-wrap { position: relative; display: inline-flex; }
.dsh-m3e-chip { appearance: none; -webkit-appearance: none; display: inline-flex; align-items: center; gap: 6px;
  border: 1px solid var(--dsw-alias-border-l2); box-shadow: none; background: transparent;
  color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12px; line-height: 1;
  padding: 5px 9px; border-radius: 8px; cursor: pointer; white-space: nowrap; }
.dsh-m3e-chip:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); }
.dsh-m3e-chip.is-on { color: var(--dsh-m3e-on, #7c5cff); border-color: var(--dsh-m3e-on, #7c5cff); }
.dsh-m3e-chip.is-on .dsh-m3e-dot { background: var(--dsh-m3e-on, #7c5cff); }
.dsh-m3e-chip.is-off { color: var(--dsw-alias-label-secondary); border-color: var(--dsw-alias-border-l2); opacity: .7; }
.dsh-m3e-chip.is-off .dsh-m3e-dot { background: var(--dsw-alias-state-idle-primary); }
.dsh-m3e-chip.is-error { color: #e06060; border-color: #e06060; opacity: 1; }
.dsh-m3e-chip.is-error .dsh-m3e-dot { background: #e06060; }
.dsh-m3e-error { font-size: 11px; line-height: 1.35; color: #e06060; padding: 4px 9px 2px; max-width: 230px; white-space: normal; }
.dsh-m3e-note { font-size: 11px; line-height: 1.35; color: var(--dsw-alias-label-secondary); padding: 4px 9px 2px; max-width: 230px; white-space: normal; }
.dsh-m3e-sep { height: 1px; margin: 4px 6px; background: color-mix(in srgb, currentColor 16%, transparent); }
.dsh-m3e-item[disabled] { opacity: .5; cursor: default; }
.dsh-m3e-chip.is-open { background: var(--dsw-alias-bg-layer-2); }
.dsh-m3e-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--dsw-alias-brand-primary); flex: none; }
.dsh-m3e-label { opacity: .85; }
.dsh-m3e-tier { font-weight: 600; }
.dsh-m3e-count { opacity: .7; font-variant-numeric: tabular-nums; }
.dsh-m3e-caret { font-size: 9px; opacity: .7; line-height: 1; transition: transform .12s ease; }
.dsh-m3e-caret.is-open { transform: rotate(180deg); }
.dsh-m3e-menu { position: absolute; bottom: calc(100% + 6px); left: 0; z-index: 40; min-width: 110px; padding: 5px;
  border-radius: 9px; border: 1px solid color-mix(in srgb, currentColor 20%, transparent);
  background: var(--dsh-surface, rgba(28,28,30,.98)); box-shadow: 0 8px 26px rgba(0,0,0,.35); display: flex; flex-direction: column; }
.dsh-m3e-item { font: inherit; font-size: 12px; text-align: left; padding: 6px 9px; border-radius: 6px;
  border: 0; background: transparent; color: inherit; cursor: pointer; }
.dsh-m3e-item:hover { background: color-mix(in srgb, currentColor 9%, transparent); }
.dsh-m3e-item.is-on { background: color-mix(in srgb, var(--dsh-m3e-on, #7c5cff) 22%, transparent); }
`

    return {
      inject: ['slots'],
      apply(ctx) {
        try {
          if (typeof document !== 'undefined' && !document.getElementById('dsh-m3e-styles')) {
            const style = document.createElement('style')
            style.id = 'dsh-m3e-styles'
            style.textContent = css
            document.head.appendChild(style)
          }
        } catch { /* non-DOM host */ }
        const slots = ctx.slots
        slots.inject('conversation.input.left', () => slots.register({
          name: 'conversation.input.left',
          id: 'dsh-m3e-mcp/surface',
          order: 87,
          label: () => 'm3e',
        }, Chip))
      },
    }
  },
})
