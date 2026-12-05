// host/cli-resolve.js 的单测：四路解析 × 兜底 × 版本比较，全在假 io 上跑，不起进程、不碰真实磁盘。
//   node --test tests/cli-resolve.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { parseVersion, compareVersions, isNewerVersion, cliCandidates, resolveCli } from '../host/cli-resolve.js'

/* ---------------- 版本比较 ---------------- */
test('parseVersion: 带 v、不带 v、预发布', () => {
  assert.deepEqual(parseVersion('v2.13.8'), { major: 2, minor: 13, patch: 8, pre: '' })
  assert.deepEqual(parseVersion('2.14.0-rc.1'), { major: 2, minor: 14, patch: 0, pre: 'rc.1' })
  assert.equal(parseVersion('not-a-version'), null)
  assert.equal(parseVersion(''), null)
})

test('compareVersions: 相等 / 大小 / 预发布低 / 解析不了当相等', () => {
  assert.equal(compareVersions('2.13.8', '2.13.8'), 0)
  assert.equal(compareVersions('2.14.0', '2.13.8'), 1)
  assert.equal(compareVersions('2.13.8', '2.14.0'), -1)
  assert.equal(compareVersions('3.0.0-rc.1', '3.0.0'), -1)
  assert.equal(compareVersions('junk', '2.0.0'), 0)
})

test('isNewerVersion', () => {
  assert.equal(isNewerVersion('2.14.0', '2.13.8'), true)
  assert.equal(isNewerVersion('2.13.8', '2.13.8'), false)
})

/* ---------------- 四路候选 ---------------- */
// 假 io：files 是"这个路径上有什么内容"的 map，exists 看 key 在不在。
// 所有路径用绝对路径（Windows 上 path.resolve 会给相对路径补 cwd，伪造的相对路径会失真）。
const makeIo = (files) => ({
  readFile: (f) => { if (!(f in files)) throw new Error('ENOENT ' + f); return files[f] },
  exists: (f) => f in files,
})
const pkgJson = (version, bin) => JSON.stringify({ version, bin })
const cfgCli = path.resolve('/fake/cfg/cli.js')
const pkgDir = path.resolve('/fake/pkg/node_modules/@m3e/mcp')
const pkgManifest = path.join(pkgDir, 'package.json')
const pkgCli = path.join(pkgDir, 'dist', 'cli.js')

test('cliCandidates: config 排第一，且 glboal 一路永远在场（即便 packageDir 为 null）', () => {
  const io = makeIo({ [cfgCli]: '' })
  const list = cliCandidates({ configured: cfgCli, packageDir: null, home: '/home', env: {}, io })
  // 真实实现里 global 是恒存在的兜底路：config 在最前，global 在末尾，package 缺席。
  assert.deepEqual(list.map((e) => e.source), ['config', 'global'])
  assert.equal(list[0].exists, true)
})

test('cliCandidates: 无 config 时依次是 package / global（无 prefix）', () => {
  const io = makeIo({})
  const list = cliCandidates({ packageDir: pkgDir, home: '/home', env: {}, io })
  assert.deepEqual(list.map((e) => e.source), ['package', 'global'])
})

test('cliCandidates: 有 npm_config_prefix 时多一路 prefix', () => {
  const io = makeIo({})
  const list = cliCandidates({ packageDir: null, home: '/home', env: { npm_config_prefix: 'C:/pfx' }, io })
  assert.deepEqual(list.map((e) => e.source), ['global', 'prefix'])
})

/* ---------------- resolveCli 的选择与兜底 ---------------- */
test('resolveCli: config 存在即胜出，且不许被 package 顶掉', () => {
  const io = makeIo({
    [cfgCli]: '',
    [pkgManifest]: pkgJson('2.13.8', 'dist/cli.js'),
    [pkgCli]: '',
  })
  const r = resolveCli({ configured: cfgCli, packageDir: pkgDir, home: '/home', env: {}, io })
  assert.equal(r.source, 'config')
  assert.equal(r.missing, false)
  assert.ok(r.alternatives.some((a) => a.source === 'package'))
})

test('resolveCli: config 配了但文件不存在 → 选中 config 且 missing=true（不静默回落）', () => {
  const io = makeIo({
    [pkgManifest]: pkgJson('2.13.8', 'dist/cli.js'),
    [pkgCli]: '',
  })
  const r = resolveCli({ configured: path.resolve('/fake/nope/cli.js'), packageDir: pkgDir, home: '/home', env: {}, io })
  assert.equal(r.source, 'config')
  assert.equal(r.missing, true)
})

test('resolveCli: 无 config，package 存在则取 package', () => {
  const io = makeIo({
    [pkgManifest]: pkgJson('2.14.0', { 'm3e-mcp': 'dist/cli.js' }),
    [pkgCli]: '',
  })
  const r = resolveCli({ packageDir: pkgDir, home: '/home', env: {}, io })
  assert.equal(r.source, 'package')
  assert.equal(r.version, '2.14.0')
  assert.equal(r.file, pkgCli)
})

test('resolveCli: 四路全无 → file/source 为 null，不抛错', () => {
  const io = makeIo({})
  const r = resolveCli({ configured: '', packageDir: null, home: '/home', env: {}, io })
  assert.equal(r.file, null)
  assert.equal(r.source, null)
})

test('resolveCli: bin 是对象时取 bin["m3e-mcp"]', () => {
  const io = makeIo({
    [pkgManifest]: pkgJson('2.13.8', { 'm3e-mcp': 'lib/main.js' }),
    [path.join(pkgDir, 'lib', 'main.js')]: '',
  })
  const r = resolveCli({ packageDir: pkgDir, home: '/home', env: {}, io })
  assert.ok(r.file.endsWith('main.js'))
})
