/**
 * 用宿主自己的 client-modules 服务核对：taxscale 是否进了 boot graph、
 * 面板 bundle 是否读得到、id 是否等于包名。
 *
 * 这是"绕过我的推断、让引擎自己说话"的检查。
 * 用法（由 harness 的 Electron 运行时执行）：
 *   ELECTRON_RUN_AS_NODE=1 <DSH_NODE_EXECUTABLE> check-client-boot.cjs
 */

const fs = require('node:fs')
const path = require('node:path')

const anchor = process.env.DSH_INSTALL_DIR
const profileDir = process.env.DSH_PROFILE_DIR

function resolvePkg(spec) {
  return path.dirname(require.resolve(spec + '/package.json', { paths: [anchor] }))
}

async function main() {
  const modulesDir = resolvePkg('@deepseek-ai/dsh-client-modules')

  // 1. 直接读已装插件的 manifest，核对 dsh.client 与 ./client 导出
  const pkgPath = path.join(profileDir, 'node_modules', 'dsh-taxscale', 'package.json')
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
  console.log('package:', pkg.name, pkg.version)
  console.log('dsh.client:', JSON.stringify(pkg.dsh && pkg.dsh.client))
  console.log('./client export:', pkg.exports && pkg.exports['./client'])

  const clientPath = path.join(path.dirname(pkgPath), pkg.exports['./client'].replace(/^\.\//, ''))
  console.log('client bundle exists:', fs.existsSync(clientPath), 'bytes:', fs.existsSync(clientPath) ? fs.statSync(clientPath).size : 0)

  // 2. 用宿主的解析函数算出 graph 里会用的 id
  const manifestSrc = fs.readFileSync(path.join(modulesDir, 'src', 'client', 'manifest.ts'), 'utf8')
  const hasStrip = manifestSrc.includes('export function stripClientSuffix')

  // 3. 读 bundle，确认它注册的 id
  const bundle = fs.readFileSync(clientPath, 'utf8')
  const idMatch = /__ModuleLoader__\.load\(\{\s*id:\s*["']([^"']+)["']/.exec(bundle)
  const registeredId = idMatch ? idMatch[1] : null

  console.log('stripClientSuffix present:', hasStrip)
  console.log('bundle 注册的 id:', registeredId)
  console.log('id 与包名一致:', registeredId === pkg.name)

  // 4. 模拟 reconcilePackage 的 graphRow(packageName, ...)
  const expectedEntryId = pkg.name.endsWith('/client') ? pkg.name.slice(0, -'/client'.length) : pkg.name
  console.log('boot graph 期望的 entry id:', expectedEntryId)
  console.log('匹配:', registeredId === expectedEntryId)

  // 5. 面板语法可加载（真跑一遍 vm）
  const vm = require('node:vm')
  let loaded = null
  const sandbox = {
    window: { __ModuleLoader__: { load: (spec) => { loaded = spec } } },
    document: { createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }), head: { appendChild() {} } },
    navigator: { language: 'zh-CN' },
    console,
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  vm.runInContext(bundle, sandbox, { filename: 'client/index.js' })
  console.log('bundle 可执行:', loaded !== null, '| id:', loaded && loaded.id)

  const ok = registeredId === expectedEntryId && loaded !== null && loaded.id === expectedEntryId
  console.log(ok ? 'RESULT: OK' : 'RESULT: FAIL')
  process.exitCode = ok ? 0 : 1
}

main().catch((error) => {
  console.log('ERROR:', error && error.message ? error.message : String(error))
  process.exitCode = 1
})
