// CLI 解析的纯逻辑层：版本比较 + 四路候选（config / package / global / prefix）。
//
// 为什么单独一个文件：这些判定以前长在 index.js 里，import 那一刻就绑定 process.env / PACKAGE_DIR /
// require.resolve，脱离进程测不了。这里把外部世界全部改成参数注入（io），index.js 传真的进来，
// 单测传假的。语义与 index.js 原实现逐行一致——这是搬家，不是重新设计。
import path from 'node:path'

// -1 / 0 / 1；同号时预发布版低于正式版。解析不了的一律当相等，不制造假告警。
export function parseVersion(text) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(text || '').trim())
  if (!match) return null
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), pre: match[4] || '' }
}

export function compareVersions(a, b) {
  const left = parseVersion(a)
  const right = parseVersion(b)
  if (!left || !right) return 0
  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1
  }
  if (left.pre === right.pre) return 0
  if (!left.pre) return 1
  if (!right.pre) return -1
  return left.pre < right.pre ? -1 : 1
}

// 两份同时存在时，谁更新要说得出来：自带那份被全局反超是"该升级依赖"的信号，不是静默用旧的。
export const isNewerVersion = (candidate, than) => compareVersions(candidate, than) > 0

/* 官方 CLI 装在哪：四条路，按顺序取第一条真实存在的文件。
     1. config        显式配置，永远第一（配了就不许被别的路悄悄顶掉，路径错就报错）
     2. package       @m3e/mcp 是本插件的 dependency，require.resolve 从包目录往上走
     3. global        %APPDATA%\npm\node_modules —— 老用户的 npm i -g 仍然算数
     4. prefix        npm_config_prefix，换过 --prefix 的人落在这里
   为什么 2 必须排在 3 前面：跑哪一版由 lockfile 决定，不被用户碰巧全局装的东西牵着走。
   全局那份降级成兜底，两份同时存在时在 m3e_status 里点名。 */
const CLI_PKG_DIR = path.join('node_modules', '@m3e', 'mcp')

function readJsonFile(io, file) {
  try { return JSON.parse(io.readFile(file)) } catch { return null }
}

// <...>/node_modules/@m3e/mcp → { file, version, exists }；bin 从包自己的清单读，不硬编码 dist/cli.js
function cliFromPackageDir(io, dir) {
  const meta = readJsonFile(io, path.join(dir, 'package.json'))
  if (!meta) return null
  const bin = meta.bin
  const rel = typeof bin === 'string' ? bin : bin && typeof bin['m3e-mcp'] === 'string' ? bin['m3e-mcp'] : path.join('dist', 'cli.js')
  const file = path.resolve(dir, rel)
  return { file, version: typeof meta.version === 'string' ? meta.version : null, exists: io.exists(file) }
}

// config 指到的是 CLI 文件本身：dist/cli.js → 包根；指到别处也只是拿不到版本，不至于崩
function cliVersionOf(io, file) {
  const dir = path.dirname(path.resolve(file))
  const meta = readJsonFile(io, path.join(dir, 'package.json')) || readJsonFile(io, path.join(path.dirname(dir), 'package.json')) || {}
  return typeof meta.version === 'string' ? meta.version : null
}

/**
 * @param {{
 *   configured?: string,
 *   packageDir: string | null,
 *   home: string,
 *   env: Record<string,string|undefined>,
 *   io: { readFile(file:string):string, exists(file:string):boolean },
 * }} opts
 */
export function cliCandidates({ configured, packageDir, home, env, io }) {
  const list = []
  if (typeof configured === 'string' && configured.trim()) {
    const file = configured.trim()
    list.push({ source: 'config', file, version: cliVersionOf(io, file), exists: io.exists(file) })
  }
  if (packageDir) list.push({ source: 'package', ...cliFromPackageDir(io, packageDir) })
  const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming')
  const globalDir = path.join(appData, 'npm', CLI_PKG_DIR)
  list.push({ source: 'global', ...(cliFromPackageDir(io, globalDir) || { file: path.join(globalDir, 'dist', 'cli.js'), version: null, exists: false }) })
  if (env.npm_config_prefix) {
    const prefixDir = path.join(env.npm_config_prefix, CLI_PKG_DIR)
    list.push({ source: 'prefix', ...(cliFromPackageDir(io, prefixDir) || { file: path.join(prefixDir, 'dist', 'cli.js'), version: null, exists: false }) })
  }
  return list
}

export function resolveCli({ configured, packageDir, home, env, io }) {
  const candidates = cliCandidates({ configured, packageDir, home, env, io })
  const configuredEntry = candidates.find((entry) => entry.source === 'config')
  const chosen = configuredEntry || candidates.find((entry) => entry.exists) || null
  return {
    file: chosen ? chosen.file : null,
    source: chosen ? chosen.source : null,
    version: chosen ? chosen.version : null,
    missing: chosen ? !chosen.exists : false,
    alternatives: candidates.filter((entry) => entry.exists && (!chosen || entry.file !== chosen.file)),
    candidates,
  }
}
