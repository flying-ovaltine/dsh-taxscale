/**
 * Web 半边自检：`node --test test/client.test.mjs`（需先 `node scripts/build-client.mjs`）
 *
 * 两类验证：
 *   1. 契约：模块 id、apply、inject、两个 slot 的参数；
 *   2. 真渲染：用最小 React 替身把组件树真跑一遍，核对关键数字与文案是否出现在页面上。
 *      只查字符串出现不够——组件真的抛错，字符串检查一样会过。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const root = fileURLToPath(new URL('..', import.meta.url))
const code = readFileSync(join(root, 'client', 'index.js'), 'utf8')

/** 把渲染结果拍平成文本。 */
function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  if (typeof node === 'object' && node.props) return textOf(node.props.children)
  return ''
}

/** 找到所有满足条件的元素。 */
function findAll(node, predicate, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, predicate, out)
    return out
  }
  if (typeof node === 'object' && node.props) {
    if (predicate(node)) out.push(node)
    findAll(node.props.children, predicate, out)
  }
  return out
}

/**
 * 假 React：hooks 用固定槽位模拟。
 * 关键点是「一次渲染里游标从头开始，但状态槽在多次渲染之间保留」——
 * 真实 React 也是这么工作的，模拟错了测试就会得出假结论。
 */
function makeReact() {
  const state = []
  let cursor = 0

  return {
    createElement: (type, props, ...children) => {
      const merged = { ...(props || {}), children: children.length === 1 ? children[0] : children }
      // 函数组件就地展开：否则断言只能看到裸字符串，组件抛错也不会被发现
      if (typeof type === 'function') return type(merged)
      return { type, props: merged }
    },
    useState(initial) {
      const index = cursor
      cursor += 1
      if (!(index in state) || state[index] === undefined) {
        state[index] = typeof initial === 'function' ? initial() : initial
      }
      const setter = (value) => {
        const next = typeof value === 'function' ? value(state[index]) : value
        if (JSON.stringify(next) !== JSON.stringify(state[index])) state[index] = next
      }
      return [state[index], setter]
    },
    useEffect() {},
    useMemo(fn) { return fn() },
    useRef(initial) { return { current: initial === undefined ? null : initial } },
    useCallback(fn) { return fn },
    __beginRender() { cursor = 0 },
    __state: state,
  }
}

/** 把组件渲染一次（等价于 React 渲染一轮）。 */
function render(React, Component) {
  React.__beginRender()
  return Component()
}

function setup(profileSeed) {
  const React = makeReact()
  let loaded = null
  const store = new Map()
  if (profileSeed) store.set('dsh.taxscale.workbench.v1', JSON.stringify(profileSeed))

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
      setItem: (key, value) => { store.set(key, value) },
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

  const Workbench = registered.find((item) => item.spec?.name === 'main').component
  return { React, exported, registered, Workbench }
}

/** 点一个按钮再重渲染。 */
function clickAndRender(React, Component, tree, label) {
  const button = findAll(tree, (node) => node.props
    && typeof node.props.onClick === 'function'
    && textOf(node) === label)[0]
  if (!button) throw new Error(`找不到按钮：${label}`)
  button.props.onClick()
  return render(React, Component)
}

/* ────────────────────────── 契约 ────────────────────────── */

test('模块契约：id 必须等于 package.json 的 name', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const { exported, registered } = setup()
  // 源码依据：dsh-client-modules 的 reconcilePackage 用 packageName 建 boot graph 行，
  // 浏览器侧 ClientEntries.create() 拿这个 id 去 Loader 解析。对不上面板整块不加载。
  assert.equal(exported.name, pkg.name,
    `模块 id（${exported.name}）与包名（${pkg.name}）不一致：面板会静默不加载`)
  assert.equal(registered.find((item) => item.spec.name === 'main').spec.key, pkg.name)
  assert.equal(registered.find((item) => item.spec.name === 'sidebar.panellist').spec.id, pkg.name)
})

test('构建产物里的 __ModuleLoader__ id 与包名一致', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const match = /__ModuleLoader__\.load\(\{\s*id:\s*['"]([^'"]+)['"]/.exec(code)
  assert.ok(match, '找不到 __ModuleLoader__.load 的 id')
  assert.equal(match[1], pkg.name)
})

test('模块契约：apply、inject、两个 slot', () => {
  const { exported, registered } = setup()
  assert.equal(typeof exported.apply, 'function')
  assert.deepEqual([...exported.inject], ['slots'])

  const main = registered.find((item) => item.spec.name === 'main')
  const side = registered.find((item) => item.spec.name === 'sidebar.panellist')
  assert.ok(main, '没有注册 main 面板')
  assert.ok(side, '没有注册侧边栏入口')
  assert.equal(typeof side.spec.order, 'number')
  assert.equal(side.spec.label(), '税衡')
})

test('只 require react，不引外部网络资源', () => {
  const requires = [...code.matchAll(/require\(['"]([^'"]+)['"]\)/g)].map((m) => m[1])
  assert.deepEqual([...new Set(requires)], ['react'])
  // 只允许 W3C 的 XML 命名空间 URI（它们不是网络请求），以及本地回环
  const urls = [...code.matchAll(/https?:\/\/[^\s'"`)]+/g)].map((m) => m[0])
  const external = urls.filter((url) => !/127\.0\.0\.1|localhost|schemas\.openxmlformats\.org|www\.w3\.org/.test(url))
  assert.deepEqual(external, [], `不应出现外部 URL：${external.join(', ')}`)
})

/* ────────────────────────── 渲染 ────────────────────────── */

test('空面板能渲染：五个页签、固定口径句、边界说明', () => {
  const { React, Workbench } = setup()
  const tree = render(React, Workbench)
  const text = textOf(tree)

  for (const label of ['① 企业与身份', '② 项目与收入', '③ 税额表', '④ 勾稽验数', '⑤ 底稿与报告']) {
    assert.ok(text.includes(label), `缺少页签：${label}`)
  }
  assert.ok(text.includes('以当期表样与主管税务机关口径为准'), '缺少固定口径句')
  assert.ok(text.includes('不出鉴证意见'), '缺少边界说明')
  assert.match(text, /政策(?:截止日|口径截止)[^\n]{0,20}20\d{2}-\d{2}-\d{2}/, '缺少政策截止日（应为 YYYY-MM-DD）')
})

test('录入数据后税额表出现在页面上（小规模 400,000×1%=4,000）', () => {
  const seed = {
    meta: { companyName: '测试科技有限公司', period: '2026-Q4' },
    identity: { taxpayer: 'small', cycle: 'quarter', cityLevel: 'city' },
    revenue: { items: [{ name: '技术服务', amount: 400000, rate: '1%', inclusive: false }] },
    halve: true,
  }
  const { React, Workbench } = setup(seed)
  const tree = render(React, Workbench)
  const taxTree = clickAndRender(React, Workbench, tree, '③ 税额表')
  const text = textOf(taxTree)

  assert.ok(text.includes('4,000.00'), `缺少增值税 4,000.00`)
  assert.ok(text.includes('增值税'), '缺少增值税行')
  assert.ok(text.includes('合计'), '缺少合计行')
})

test('一般纳税人：销项 130,000 − 进项 78,000 = 52,000', () => {
  const seed = {
    identity: { taxpayer: 'general', cycle: 'month', cityLevel: 'city' },
    revenue: {
      outputs: [{ name: '货物', net: 1000000, rate: '13%' }],
      inputs: [{ name: '采购', net: 600000, rate: '13%' }],
    },
  }
  const { React, Workbench } = setup(seed)
  const tree = render(React, Workbench)
  const taxTree = clickAndRender(React, Workbench, tree, '③ 税额表')
  const text = textOf(taxTree)

  assert.ok(text.includes('130,000.00'), '缺少销项税额')
  assert.ok(text.includes('78,000.00'), '缺少进项税额')
  assert.ok(text.includes('52,000.00'), '缺少应纳增值税')
})

test('五个页签都能渲染，不抛错', () => {
  const seed = {
    meta: { companyName: '测试公司', period: '2026-Q4' },
    identity: { taxpayer: 'small', cycle: 'quarter', cityLevel: 'city' },
    revenue: { items: [{ name: '服务', amount: 500000, rate: '1%' }] },
    stamps: [{ kind: 'sale', amount: 565000, vatSeparated: true }],
    statements: { income: { revenue: 500000 }, vatDeclared: { declaredSales: 400000 } },
    halve: true,
  }
  for (const label of ['② 项目与收入', '③ 税额表', '④ 勾稽验数', '⑤ 底稿与报告']) {
    const { React, Workbench } = setup(seed)
    const tree = render(React, Workbench)
    const next = clickAndRender(React, Workbench, tree, label)
    const text = textOf(next)
    assert.ok(text.length > 200, `${label} 内容过少（${text.length}）`)
  }
})

test('勾稽页显示等式、成因、"解释不了就是"', () => {
  const seed = {
    statements: {
      income: { revenue: 5000000 },
      vatDeclared: { declaredSales: 4200000 },
    },
  }
  const { React, Workbench } = setup(seed)
  const tree = render(React, Workbench)
  const recon = clickAndRender(React, Workbench, tree, '④ 勾稽验数')
  const text = textOf(recon)

  assert.ok(text.includes('解释不了就是'), '缺少"解释不了就是"')
  assert.ok(text.includes('可能成因'), '缺少可能成因')
  assert.ok(text.includes('需要什么资料'), '缺少所需资料')
  assert.ok(text.includes('800,000'), `缺少差额 800,000`)
})

test('收窄到高危时页面出现高危标记', () => {
  const seed = {
    statements: {
      income: { revenue: 5000000 },
      vatDeclared: { declaredSales: 3000000 },
    },
  }
  const { React, Workbench } = setup(seed)
  const tree = render(React, Workbench)
  const recon = clickAndRender(React, Workbench, tree, '④ 勾稽验数')
  const text = textOf(recon)
  assert.ok(text.includes('高危'), '缺少高危标记')
})

test('报告页显示风险体检与等级', () => {
  const seed = {
    identity: { taxpayer: 'small', cycle: 'quarter', cityLevel: 'city' },
    revenue: { items: [{ name: '服务', amount: 500000, rate: '1%' }] },
    stamps: [{ kind: 'sale', amount: 500000, vatSeparated: true }],
    halve: true,
  }
  const { React, Workbench } = setup(seed)
  const tree = render(React, Workbench)
  const reportTree = clickAndRender(React, Workbench, tree, '⑤ 底稿与报告')
  const text = textOf(reportTree)

  assert.ok(text.includes('风险体检'), '缺少风险体检')
  assert.ok(text.includes('分数可以补，红线补不了'), '缺少红线说明')
})

test('报告页默认就展开底稿与报告，不藏在按钮后面', () => {
  const seed = {
    meta: { companyName: '测试科技有限公司', period: '2026-Q4' },
    identity: { taxpayer: 'small', cycle: 'quarter', cityLevel: 'city' },
    revenue: { items: [{ name: '技术服务', amount: 400000, rate: '1%' }] },
    halve: true,
  }
  const { React, Workbench } = setup(seed)
  const tree = render(React, Workbench)
  const reportTree = clickAndRender(React, Workbench, tree, '⑤ 底稿与报告')
  const text = textOf(reportTree)

  // 一进页签就该看到，不需要再点任何按钮
  assert.ok(text.includes('测试科技有限公司 税费测算底稿'), '底稿没有默认展开')
  assert.ok(text.includes('二、税额表'), '底稿缺少税额表段')
  assert.ok(text.includes('非鉴证意见'), '底稿缺少边界声明')
  assert.ok(text.includes('财税合规检测报告'), '报告没有默认展开')
  assert.ok(text.includes('一、数据质量结论'), '报告缺少第一段')
})

test('切换纳税人身份会改变页面上的计算结果', () => {
  const seed = {
    identity: { taxpayer: 'small', cycle: 'quarter', cityLevel: 'city' },
    revenue: { items: [{ name: '服务', amount: 400000, rate: '1%' }] },
    halve: false,
  }
  const { React, Workbench, exported } = setup(seed)
  void exported
  let tree = render(React, Workbench)
  let text = textOf(clickAndRender(React, Workbench, tree, '③ 税额表'))
  assert.ok(text.includes('4,000.00'), '小规模应纳 4,000')

  // 切回身份页改身份
  tree = clickAndRender(React, Workbench, tree, '① 企业与身份')
  const select = findAll(tree, (node) => node.type === 'select'
    && node.props.value === 'small')[0]
  assert.ok(select, '找不到纳税人身份下拉框')
  select.props.onChange({ target: { value: 'general' } })
  tree = render(React, Workbench)
  text = textOf(clickAndRender(React, Workbench, tree, '③ 税额表'))
  // 一般纳税人下 items 不参与销项，应纳为 0
  assert.ok(text.includes('0.00'), '切到一般纳税人后应纳应为 0')
})

test('构建产物包含面板与引擎，不是空壳', () => {
  assert.ok(code.includes('税衡 · 财税师工作台'))
  assert.ok(code.includes('function computeAll'))
  assert.ok(code.includes('function smallScaleVat'))
  assert.ok(code.includes('function renderWorksheet'))
  assert.ok(code.includes('__ModuleLoader__.load'))
  assert.ok(code.length > 150000, `产物过小：${code.length}`)
})

/* ────────── 可用性测试报告 P0/P1 界面回归 ────────── */

test('P0-1：构建产物不再依赖原生 prompt/confirm（webview 里点了没反应）', () => {
  assert.ok(!/window\.(prompt|confirm)\s*\(/.test(code), '面板不应再调用 window.prompt/confirm')
  assert.ok(code.includes('tx-modal'), '应有自定义对话框样式')
})

test('P0-1：点「新建客户」弹出面板内对话框，不再静默无响应', () => {
  const { React, Workbench } = setup()
  let tree = render(React, Workbench)
  tree = clickAndRender(React, Workbench, tree, '新建客户')
  const text = textOf(tree)
  assert.ok(text.includes('新建客户'), '应弹出新建客户对话框')
  assert.ok(text.includes('一个客户下可以有多个申报期间'), '对话框应有说明文字')
})

test('P0-1：点「结转到下一期」弹出确认框', () => {
  const { React, Workbench } = setup()
  let tree = render(React, Workbench)
  // 先填一个能被 nextPeriod 识别的期间
  tree = clickAndRender(React, Workbench, tree, '① 企业与身份')
  const periodField = findAll(tree, (node) => node.type === 'input' && node.props.placeholder === '2026-Q4 或 2026-11')[0]
  assert.ok(periodField, '找不到期间输入框')
  periodField.props.onChange({ target: { value: '2026-Q4' } })
  tree = render(React, Workbench)
  tree = clickAndRender(React, Workbench, tree, '结转到下一期')
  assert.ok(textOf(tree).includes('把本期的期末留抵'), '应弹出结转确认框')
})

test('P0-2：一般纳税人进项区有「加一行进项」按钮', () => {
  const { React, Workbench } = setup()
  let tree = render(React, Workbench)
  // 切到一般纳税人
  tree = clickAndRender(React, Workbench, tree, '① 企业与身份')
  const select = findAll(tree, (node) => node.type === 'select' && node.props.value === 'small')[0]
  select.props.onChange({ target: { value: 'general' } })
  tree = render(React, Workbench)
  tree = clickAndRender(React, Workbench, tree, '② 项目与收入')
  const text = textOf(tree)
  assert.ok(text.includes('加一行进项'), '进项区应有加一行按钮')
  assert.ok(text.includes('下载模板'), '进项区应有下载模板入口')
})

test('P1-2：切换纳税人身份给出数据隔离提示', () => {
  const { React, Workbench } = setup()
  let tree = render(React, Workbench)
  tree = clickAndRender(React, Workbench, tree, '① 企业与身份')
  const select = findAll(tree, (node) => node.type === 'select' && node.props.value === 'small')[0]
  select.props.onChange({ target: { value: 'general' } })
  tree = render(React, Workbench)
  assert.ok(textOf(tree).includes('切回来还在，不是数据丢了'), '应有身份切换数据隔离提示')
})

test('P0-3：面板根容器有 overflow-y，整页可滚动', () => {
  assert.ok(code.includes('overflow-y:auto'), '面板应有纵向滚动')
  assert.ok(code.includes('overscroll-behavior:contain'), '滚动不应冒泡到宿主')
})

test('P1-1：点页内「复制测算简报」有可见反馈对话框，不再是静默无响应', async () => {
  const { React, Workbench } = setup()
  let tree = render(React, Workbench)
  tree = clickAndRender(React, Workbench, tree, '⑤ 底稿与报告')
  const button = findAll(tree, (node) => node.props
    && typeof node.props.onClick === 'function'
    && textOf(node) === '复制测算简报')[0]
  assert.ok(button, '底稿页应有复制测算简报按钮')
  await button.props.onClick()
  tree = render(React, Workbench)
  const text = textOf(tree)
  assert.ok(text.includes('简报已复制') || text.includes('自动复制失败'), '点击后应有可见反馈，不能静默')
})

test('P1-1：复制成功对话框有「显示文本」兜底，webview 里也能拿到文本', async () => {
  const { React, Workbench } = setup()
  let tree = render(React, Workbench)
  tree = clickAndRender(React, Workbench, tree, '⑤ 底稿与报告')
  const button = findAll(tree, (node) => node.props
    && typeof node.props.onClick === 'function'
    && textOf(node) === '复制测算简报')[0]
  await button.props.onClick()
  tree = render(React, Workbench)
  if (textOf(tree).includes('简报已复制')) {
    assert.ok(textOf(tree).includes('显示文本'), '成功对话框应提供手动显示文本入口')
  }
})
