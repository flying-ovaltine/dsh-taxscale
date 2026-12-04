/**
 * 生成 client/index.js：把 engine/ 与 client/ 的纯逻辑打包进浏览器可跑的模块。
 *
 * 为什么要有这个脚本：面板要在浏览器里算税、读表、导出 xlsx，
 * 而 engine/ 用的是 ESM import 与 node:zlib。这里做的事就是：
 *   1. 按依赖顺序把模块内联成一个作用域，import/export 变成同作用域函数；
 *   2. node:zlib 那一个点换成 DecompressionStream（走 xlsx-browser.js）；
 *   3. 外面套 DSH 客户端模块契约（window.__ModuleLoader__.load + require('react')）。
 *
 * 不引打包器：这个插件不该有构建依赖，改一个字跑一下 node 就行。
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))

/**
 * 内联顺序：被依赖的在前。
 * client/ 下的 strings 与 store 也内联——它们和面板在同一个模块作用域里。
 */
const MODULES = [
  'engine/util.js',
  'engine/zip.js',
  'engine/xlsx-xml.js',
  'engine/xlsx-browser.js',
  'engine/vat.js',
  'engine/other-taxes.js',
  'engine/cit.js',
  'engine/iit.js',
  'engine/reconcile.js',
  'engine/index.js',
  'engine/carryforward.js',
  'engine/sanity.js',
  'engine/render.js',
  'engine/export.js',
  'engine/import.js',
  'client/strings.js',
  'client/store.js',
]

const PANEL = 'client/panel.js'

/**
 * 把 ESM 源码转成同作用域代码：
 *   - 删掉 import 语句（靠内联顺序保证已被定义）
 *   - export function/const/class 去掉 export 关键字
 *   - export { a, b } / export { x as y } 去掉
 *   - export default 去掉
 */
function inlineModule(source, name) {
  let code = source
  // 顶格 import ... from '...'（ESM 的 import 一定在行首）
  code = code.replace(/^import\s[\s\S]*?from\s*['"][^'"]+['"]\s*;?[ \t]*$/gm, '')
  code = code.replace(/^import\s*['"][^'"]+['"]\s*;?[ \t]*$/gm, '')
  // export { ... } [from '...']
  code = code.replace(/^export\s*\{[^}]*\}\s*(?:from\s*['"][^'"]+['"])?\s*;?[ \t]*$/gm, '')
  // export function / export const / export let / export class
  code = code.replace(/^export\s+(async\s+)?function\s/gm, (_m, asyncWord) => `${asyncWord || ''}function `)
  code = code.replace(/^export\s+(const|let|var|class)\s/gm, '$1 ')
  // export default X
  code = code.replace(/^export\s+default\s+/gm, 'const __default__ = ')

  return `/* ── ${name} ── */\n${code.trim()}\n`
}

function buildBody() {
  const parts = []
  for (const name of MODULES) {
    const source = readFileSync(join(root, name), 'utf8')
    parts.push(inlineModule(source, name))
  }
  // strings.js 的 export default 变成 __default__，这里接回 DICT 这个名字
  if (!/\bconst DICT\b/.test(parts.join('\n'))) {
    throw new Error('strings.js 的默认导出没有落地成 DICT')
  }
  return parts.join('\n')
}

function build() {
  const body = buildBody()
  const panel = inlineModule(readFileSync(join(root, PANEL), 'utf8'), PANEL)

  // 关键：浏览器模块的 id 必须等于 package.json 的 name。
  // 源码依据：dsh-client-modules 的 reconcilePackage 用 packageName 建 boot graph 行，
  // 浏览器侧 ClientEntries.create() 再拿这个 id 去 Loader 里解析插件条目。
  // 写成 row id 或短名，面板会整块不加载（不报错，只是没了）。
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const moduleId = pkg.name

  const code = `/**
 * 税衡 · 财税师工作台 —— Web 半边（左侧边栏入口 + 测算面板）。
 *
 * 这个文件是**生成产物**，不要直接改。
 * 改 client/panel.js、client/strings.js、client/store.js 或 engine/*.js，
 * 然后跑：node scripts/build-client.mjs
 *
 * 面板负责：录项目收入、实时算税额、跑三表勾稽、导出底稿与报告。
 * 算税逻辑与 Host 工具共用同一份 engine/，面板上看到的数与对话里报的数一定一致。
 *
 * 自包含：只 require("react")，不联网、不引 CDN、不用外部图标。
 */
(function () {
  function makeFactory() {
    return (require) => {
      const module = { exports: {} }
      const React = require('react')
      const h = React.createElement
      const { useState, useEffect, useMemo, useRef, useCallback } = React

${body}

${panel}

      module.exports = { apply, inject, name: PLUGIN_ID }
      return module.exports
    }
  }

  window.__ModuleLoader__.load({ id: ${JSON.stringify(moduleId)}, factory: makeFactory() })
})()
`

  const target = join(root, 'client', 'index.js')
  writeFileSync(target, code, 'utf8')
  const bytes = Buffer.byteLength(code, 'utf8')
  console.log(`[build-client] 写出 client/index.js（${(bytes / 1024).toFixed(1)} KB，模块 id = ${moduleId}）`)
}

build()
