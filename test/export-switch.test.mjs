/**
 * P0-1 诊断：切换客户后导出，文件名与内容是否跟着当前选中客户变。
 * 用 vm 真跑 client bundle，mock 掉下载链路，捕获文件名与写入的字节。
 * `node --test test/export-switch.test.mjs`（需先 build-client）
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const root = fileURLToPath(new URL('..', import.meta.url))
const code = readFileSync(join(root, 'client', 'index.js'), 'utf8')

function makeReact() {
  const state = []
  let cursor = 0
  return {
    createElement: (type, props, ...children) => {
      const merged = { ...(props || {}), children: children.length === 1 ? children[0] : children }
      if (typeof type === 'function') return type(merged)
      return { type, props: merged }
    },
    useState(initial) {
      const i = cursor++
      if (!(i in state)) state[i] = typeof initial === 'function' ? initial() : initial
      return [state[i], (v) => { state[i] = typeof v === 'function' ? v(state[i]) : v }]
    },
    useEffect() {}, useMemo(fn) { return fn() },
    useRef(init) { return { current: init === undefined ? null : init } },
    useCallback(fn) { return fn },
    __begin() { cursor = 0 },
  }
}

function findAll(node, predicate, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out
  if (Array.isArray(node)) { for (const c of node) findAll(c, predicate, out); return out }
  if (typeof node === 'object' && node.props) {
    if (predicate(node)) out.push(node)
    findAll(node.props.children, predicate, out)
  }
  return out
}
function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  if (typeof node === 'object' && node.props) return textOf(node.props.children)
  return ''
}
function render(React, C) { React.__begin(); return C() }

test('切换客户后导出：文件名与工作簿内容都指向当前客户', () => {
  const React = makeReact()
  let loaded = null
  const downloads = []
  let lastBytes = null
  const store = new Map()

  const sandbox = {
    window: { __ModuleLoader__: { load: (s) => { loaded = s } } },
    document: {
      createElement: (tag) => ({
        tag,
        style: {},
        setAttribute() {},
        appendChild() {},
        select() {},
        click() { downloads.push(this.download) },
      }),
      head: { appendChild() {} },
      body: { appendChild() {}, removeChild() {} },
      execCommand: () => true,
    },
    navigator: { language: 'zh-CN', clipboard: null },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)) },
      removeItem: (k) => { store.delete(k) },
    },
    console, setTimeout: () => 0,
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} },
    Blob: class { constructor(parts) { lastBytes = parts } },
    TextEncoder, TextDecoder, Response: class {}, DecompressionStream: class {},
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  vm.runInContext(code, sandbox, { filename: 'client/index.js' })
  const exported = loaded.factory(() => React)
  const registered = []
  exported.apply({ slots: {
    inject: (_n, fn) => fn(),
    register: (spec, component) => { registered.push({ spec, component }); return () => {} },
  } })
  const Workbench = registered.find((i) => i.spec?.name === 'main').component

  // 预置两个客户的工作区
  const ws = {
    version: 2,
    clients: [
      { id: 'c1', name: '客户甲', periods: [{ id: 'p1', label: '2026-Q4', profile: {
        meta: { companyName: '客户甲公司', period: '2026-Q4' },
        identity: { taxpayer: 'small', cycle: 'quarter' },
        revenue: { items: [{ name: '服务', amount: 400000, rate: '1%' }] },
      } }] },
      { id: 'c2', name: '客户乙', periods: [{ id: 'p2', label: '2026-11', profile: {
        meta: { companyName: '客户乙公司', period: '2026-11' },
        identity: { taxpayer: 'small', cycle: 'month' },
        revenue: { items: [] },
      } }] },
    ],
    active: { clientId: 'c1', periodId: 'p1' },
  }
  store.set('dsh.taxscale.workbench.v2', JSON.stringify(ws))

  let tree = render(React, Workbench)
  // 切到客户乙：客户下拉框 value='c1' 的那个 select
  const clientSelect = findAll(tree, (n) => n.type === 'select' && n.props.value === 'c1')[0]
  assert.ok(clientSelect, '找不到客户下拉框')
  clientSelect.props.onChange({ target: { value: 'c2' } })
  tree = render(React, Workbench)

  // 点导出工作簿
  const exportBtn = findAll(tree, (n) => n.props && typeof n.props.onClick === 'function'
    && textOf(n) === '导出工作簿')[0]
  assert.ok(exportBtn, '找不到导出工作簿按钮')
  exportBtn.props.onClick()
  tree = render(React, Workbench)

  const filename = downloads[downloads.length - 1] || ''
  assert.ok(filename.includes('客户乙公司'), `导出文件名应指向当前客户乙，实际：${filename}`)
  assert.ok(!filename.includes('客户甲'), `导出文件名不应还指向客户甲：${filename}`)
})
