// tests/fixtures/fake-mcp.mjs — 一个可以按需装死的 MCP stdio server，只给 tests/probe.mjs 注入错误用。
//
//   node fake-mcp.mjs ok          正常应答（initialize / tools/list / tools/call）
//   node fake-mcp.mjs hang-init   不回 initialize      → 握手超时
//   node fake-mcp.mjs hang-list   回 initialize，不回 tools/list → 列表超时
//   node fake-mcp.mjs hang-call   回 initialize 与 tools/list，不回 tools/call → 调用超时
//   node fake-mcp.mjs crash       立刻退出 code 3      → 启动阶段就失败
//
// 它故意只实现协议的一小段：桥只需要 initialize / tools/list / tools/call 这三条。
// 模式优先取环境变量 FAKE_MCP_MODE —— 桥只会 spawn `node <cli 路径>`，塞不进 argv。
const mode = process.env.FAKE_MCP_MODE || process.argv[2] || 'ok'

const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
const result = (id, payload) => reply({ jsonrpc: '2.0', id, result: payload })

if (mode === 'crash') process.exit(3)

let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index)
    buffer = buffer.slice(index + 1)
    if (!line.trim()) continue
    let message
    try { message = JSON.parse(line) } catch { continue }

    if (message.method === 'initialize') {
      if (mode === 'hang-init') continue
      result(message.id, {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'fake-m3e', version: '0.0.0' },
      })
      continue
    }
    if (message.method === 'tools/list') {
      if (mode === 'hang-list') continue
      result(message.id, { tools: [{ name: 'ping', description: 'Fake ping used by tests/probe.mjs.', inputSchema: { type: 'object', properties: {} } }] })
      continue
    }
    if (message.method === 'tools/call') {
      if (mode === 'hang-call') continue
      result(message.id, { content: [{ type: 'text', text: 'pong' }] })
      continue
    }
    if (message.id !== undefined) result(message.id, {})
  }
})
process.stdin.on('end', () => process.exit(0))
