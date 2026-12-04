/**
 * store 工作区模型自检：`node --test test/store.test.mjs`
 *
 * 直接 import store.js 的纯函数（不依赖浏览器），用内存版 localStorage。
 * 覆盖：v1→v2 迁移、多客户多期间、切换、结转写入、复核留痕。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

// 造一个内存 localStorage，再在 import 前挂到 globalThis
const mem = new Map()
const fakeLocalStorage = {
  getItem: (key) => (mem.has(key) ? mem.get(key) : null),
  setItem: (key, value) => { mem.set(key, String(value)) },
  removeItem: (key) => { mem.delete(key) },
}
globalThis.localStorage = fakeLocalStorage

const store = await import('../client/store.js')

function reset() {
  mem.clear()
}

test('空工作区：一个客户、一个期间、active 指向它', () => {
  reset()
  const ws = store.loadWorkspace()
  assert.equal(ws.version, 2)
  assert.equal(ws.clients.length, 1)
  assert.equal(ws.clients[0].periods.length, 1)
  assert.equal(ws.active.clientId, ws.clients[0].id)
  assert.equal(ws.active.periodId, ws.clients[0].periods[0].id)
})

test('v1 数据自动迁移：不丢企业名与录入', () => {
  reset()
  mem.set('dsh.taxscale.workbench.v1', JSON.stringify({
    meta: { companyName: '历史公司', period: '2026-Q4' },
    identity: { taxpayer: 'general' },
    revenue: { items: [{ name: '服务', amount: 400000, rate: '1%' }] },
  }))
  const ws = store.loadWorkspace()
  assert.equal(ws.clients.length, 1)
  assert.equal(ws.clients[0].name, '历史公司')
  const period = ws.clients[0].periods[0]
  assert.equal(period.profile.identity.taxpayer, 'general')
  assert.equal(period.profile.revenue.items.length, 1)
  // 迁移后已落盘到 v2
  assert.ok(mem.has('dsh.taxscale.workbench.v2'))
})

test('多客户：新增客户互不干扰', () => {
  reset()
  const ws0 = store.loadWorkspace()
  const { workspace: ws1, clientId: id1 } = store.addClient(ws0, '甲公司')
  const { workspace: ws2, clientId: id2 } = store.addClient(ws1, '乙公司')
  assert.equal(ws2.clients.length, 3) // 空工作区自带一个 + 甲 + 乙
  assert.notEqual(id1, id2)
  assert.equal(store.findClient(ws2, id2).name, '乙公司')
})

test('多期间：同一客户下多个期间，active 可切换', () => {
  reset()
  const ws0 = store.loadWorkspace()
  const clientId = ws0.clients[0].id
  const { workspace: ws1, periodId: p1 } = store.addPeriod(ws0, clientId, '2026-Q3')
  const { workspace: ws2, periodId: p2 } = store.addPeriod(ws1, clientId, '2026-Q4')
  const client = store.findClient(ws2, clientId)
  assert.equal(client.periods.length, 3) // 自带 1 个 + 2 个
  assert.equal(ws2.active.periodId, p2)

  const ws3 = store.switchPeriod(ws2, clientId, p1)
  assert.equal(ws3.active.periodId, p1)
})

test('upsertPeriodProfile：只改目标期间，别的期间不动', () => {
  reset()
  const ws0 = store.loadWorkspace()
  const clientId = ws0.clients[0].id
  const { workspace: ws1, periodId: p1 } = store.addPeriod(ws0, clientId, '2026-Q3')
  const { workspace: ws2, periodId: p2 } = store.addPeriod(ws1, clientId, '2026-Q4')

  const profile = store.findPeriod(store.findClient(ws2, clientId), p2).profile
  const changed = { ...profile, meta: { ...profile.meta, companyName: '改名了' } }
  const ws3 = store.upsertPeriodProfile(ws2, clientId, p2, changed)

  const client = store.findClient(ws3, clientId)
  assert.equal(store.findPeriod(client, p2).profile.meta.companyName, '改名了')
  assert.notEqual(store.findPeriod(client, p1).profile.meta.companyName, '改名了')
})

test('activePeriod 引用失效时回落到第一个客户第一个期间', () => {
  reset()
  const ws = store.loadWorkspace()
  const broken = { ...ws, active: { clientId: '不存在', periodId: '也不存在' } }
  const period = store.activePeriod(broken)
  assert.ok(period)
})

test('复核留痕：按期间独立存取', () => {
  reset()
  store.saveReview('p1', { verdict: '通过', reviewer: '张会计', note: '核了销项进项' })
  store.saveReview('p2', { verdict: '需整改', reviewer: '李会计', note: '' })

  const r1 = store.loadReview('p1')
  const r2 = store.loadReview('p2')
  assert.equal(r1.verdict, '通过')
  assert.equal(r1.reviewer, '张会计')
  assert.equal(r2.verdict, '需整改')
  assert.ok(r1.at, '复核记录应带时间戳')
  assert.equal(store.loadReview('p3'), null)
})

test('clearWorkspace：清掉 v1 与 v2 与复核', () => {
  reset()
  mem.set('dsh.taxscale.workbench.v1', '{}')
  mem.set('dsh.taxscale.workbench.v2', '{}')
  mem.set('dsh.taxscale.review.v1', '{}')
  store.clearWorkspace()
  assert.ok(!mem.has('dsh.taxscale.workbench.v1'))
  assert.ok(!mem.has('dsh.taxscale.workbench.v2'))
  assert.ok(!mem.has('dsh.taxscale.review.v1'))
})

test('renameClient 改名', () => {
  reset()
  const ws0 = store.loadWorkspace()
  const id = ws0.clients[0].id
  const ws1 = store.renameClient(ws0, id, '新名字')
  assert.equal(store.findClient(ws1, id).name, '新名字')
})
