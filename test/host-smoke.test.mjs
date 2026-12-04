/**
 * 真实宿主冒烟：用 vm 完整跑一遍 client bundle 的 apply + 渲染，
 * 模拟各种 localStorage 状态，抓运行时崩溃。
 * `node --test test/host-smoke.test.mjs`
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
      const index = cursor
      cursor += 1
      if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial
      const setter = (value) => {
        state[index] = typeof value === 'function' ? value(state[index]) : value
      }
      return [state[index], setter]
    },
    useEffect() {},
    useMemo(fn) { return fn() },
    useRef(init) { return { current: init === undefined ? null : init } },
    useCallback(fn) { return fn },
    __begin() { cursor = 0 },
  }
}

/** 各种 localStorage 初始状态，模拟真实宿主的残留数据。 */
function runWith(storeEntries) {
  const React = makeReact()
  let loaded = null
  const store = new Map(storeEntries)
  const sandbox = {
    window: { __ModuleLoader__: { load: (spec) => { loaded = spec } } },
    document: {
      createElement: () => ({ style: {}, setAttribute() {}, appendChild() {}, select() {}, click() {} }),
      head: { appendChild() {} },
      body: { appendChild() {}, removeChild() {} },
      execCommand: () => true,
    },
    navigator: { language: 'zh-CN', clipboard: null },
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => { store.set(key, String(value)) },
      removeItem: (key) => { store.delete(key) },
    },
    console,
    setTimeout: () => 0,
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} },
    Blob: class {},
    TextEncoder,
    TextDecoder,
    Response: class {},
    DecompressionStream: class {},
    confirm: () => true,
    prompt: () => null,
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  vm.runInContext(code, sandbox, { filename: 'client/index.js' })

  const exported = loaded.factory(() => React)
  const registered = []
  exported.apply({
    slots: {
      inject: (_name, fn) => fn(),
      register: (spec, component) => { registered.push({ spec, component }); return () => {} },
    },
  })
  const Workbench = registered.find((item) => item.spec?.name === 'main')?.component
  if (!Workbench) throw new Error('没有注册 main 面板')

  React.__begin()
  const tree = Workbench()
  // 遍历整棵树找函数组件，逐个展开，确保没有遗漏的运行时错误
  return { tree, store }
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  if (typeof node === 'object' && node.props) return textOf(node.props.children)
  return ''
}

test('空 localStorage：干净启动渲染不崩', () => {
  const { tree } = runWith([])
  const text = textOf(tree)
  assert.ok(text.includes('税衡 · 财税师工作台'))
  assert.ok(text.includes('客户与期间'))
  assert.ok(text.includes('结转到下一期'))
})

test('v1 旧数据：迁移后渲染不崩，数据不丢', () => {
  const v1 = {
    meta: { companyName: '历史公司', period: '2026-Q4' },
    identity: { taxpayer: 'general' },
    revenue: { items: [{ name: '服务', amount: 400000, rate: '1%' }] },
  }
  const { tree, store } = runWith([['dsh.taxscale.workbench.v1', JSON.stringify(v1)]])
  const text = textOf(tree)
  assert.ok(text.includes('历史公司'), '迁移后应显示企业名')
  // 迁移后落盘 v2
  assert.ok(store.has('dsh.taxscale.workbench.v2'))
})

test('v2 数据带活动引用失效：回落到第一客户第一期间', () => {
  const v2 = {
    version: 2,
    clients: [{ id: 'c1', name: '甲公司', periods: [{ id: 'p1', label: '2026-Q4', profile: { meta: { companyName: '甲公司', period: '2026-Q4' } }, createdAt: '', updatedAt: '' }] }],
    active: { clientId: '不存在的', periodId: '也不存在' },
  }
  const { tree } = runWith([['dsh.taxscale.workbench.v2', JSON.stringify(v2)]])
  const text = textOf(tree)
  assert.ok(text.includes('甲公司'), '活动引用失效应回落到第一客户')
  assert.ok(text.includes('税衡 · 财税师工作台'))
})

test('v2 多客户多期间：切换条列出所有客户与期间', () => {
  const profile = {
    meta: { companyName: '甲公司', period: '2026-Q4' },
    identity: { taxpayer: 'small' },
  }
  const v2 = {
    version: 2,
    clients: [
      {
        id: 'c1', name: '甲公司',
        periods: [
          { id: 'p1', label: '2026-Q3', profile: { ...profile, meta: { ...profile.meta, period: '2026-Q3' } }, createdAt: '', updatedAt: '' },
          { id: 'p2', label: '2026-Q4', profile, createdAt: '', updatedAt: '' },
        ],
      },
      { id: 'c2', name: '乙公司', periods: [{ id: 'p3', label: '2026-Q4', profile: { ...profile, meta: { ...profile.meta, companyName: '乙公司' } }, createdAt: '', updatedAt: '' }] },
    ],
    active: { clientId: 'c1', periodId: 'p2' },
  }
  const { tree } = runWith([['dsh.taxscale.workbench.v2', JSON.stringify(v2)]])
  const text = textOf(tree)
  assert.ok(text.includes('甲公司'))
  assert.ok(text.includes('乙公司'))
  assert.ok(text.includes('2026-Q3'))
  assert.ok(text.includes('2026-Q4'))
})
