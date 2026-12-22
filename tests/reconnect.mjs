// tests/reconnect.mjs — 单独进程，专门验自动重连：进程被杀后自己回来，连续崩 4 次会停手。
// 放进独立进程是为了能确定"自己的子进程"是谁（父 PID 就是本进程），探针只读它的 JSON 结论。
//
//   node tests/reconnect.mjs      → 最后一行是结果 JSON，退出码 0 表示通过
import { execFileSync } from 'node:child_process'
import { apply } from '../host/index.js'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const registered = new Map()
const commands = new Map()
const defNamed = (registry, name, agent = undefined) => (registry && typeof registry.getAll === 'function' ? registry.getAll(agent).find((def) => def && def.name === name) : undefined)
const totalDefs = (registry) => (registry && typeof registry.getAll === 'function' ? registry.getAll(undefined).length : 0)
const ctx = {
  tools: {
    register: (def) => { registered.set(def.name, def); return () => registered.delete(def.name) },
    include: (registry) => { ctx.included = registry; return () => { if (ctx.included === registry) ctx.included = null } },
    getAll: (agent) => (ctx.included ? ctx.included.getAll(agent) : []),
  },
  effect: (fn) => { const d = fn(); return () => { if (typeof d === 'function') d() } },
  commands: { register: (def) => { commands.set(def.name, def); return () => commands.delete(def.name) } },
  inject: (_names, cb) => { try { cb(ctx) } catch { /* 没有 webServer 就跳过路由 */ } },
}
const childPid = () => {
  if (process.platform !== 'win32') return null
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-Command',
      `(Get-CimInstance Win32_Process -Filter "ParentProcessId=${process.pid}" | Select-Object -First 1).ProcessId`], { encoding: 'utf8' }).trim()
    return out ? Number(out) : null
  } catch { return null }
}
const killChild = () => {
  const pid = childPid()
  if (!pid) return false
  try { execFileSync('taskkill', ['/PID', String(pid), '/F'], { stdio: 'ignore' }); return true } catch { return false }
}

const agent = { id: 'reconnect-probe' }
apply(ctx, { autoReconnect: true, reconnectDelaysMs: [80, 80, 80], initTimeoutMs: 8000, listTimeoutMs: 8000 })
const surf = defNamed(ctx.tools, 'm3e_surface')
await surf.execute({ surface: 'on' }, { agent })   // 先让会话开启，MCP 工具才会注册
const started = Date.now()
while (Date.now() - started < 15_000 && totalDefs(ctx.tools) < 8) await sleep(100)

const status = defNamed(ctx.tools, 'm3e_status')

const result = { killed: 0, firstRestart: null, gaveUp: null }
if (process.platform === 'win32') {
  killChild()
  result.killed += 1
  await sleep(600)                             // 80ms 退避 + 启动
  const after = await status.execute({}, { agent })
  result.firstRestart = { running: after.mcp.running, restarts: after.mcp.restarts, visible: after.mcp.visible }

  for (let i = 0; i < 3; i += 1) {
    if (!killChild()) break
    result.killed += 1
    await sleep(400)
  }
  await sleep(400)
  const end = await status.execute({}, { agent })
  result.gaveUp = { running: end.mcp.running, restarts: end.mcp.restarts, error: String(end.mcp.lastError || '') }
  await surf.execute({ surface: 'on' }, { agent })    // 收尾：把开关留在开的默认态
}

console.log(JSON.stringify(result))
process.exit(0)
