/**
 * 税衡 · 财税师工作台 —— 面板主体（React 组件 + 插槽注册）。
 *
 * 五个页签对应一遍真实的活：
 *   ① 企业与身份 → ② 项目与收入 → ③ 税额表 → ④ 勾稽验数 → ⑤ 底稿与报告
 *
 * 面板只负责录入与展示，所有数字来自 computeAll()。这里不做任何税额计算——
 * 一旦面板自己算一遍，它和底稿就会出现第二个真相源。
 */

import DICT, { CSS } from './strings.js'
import {
  emptyProfile, loadWorkspace, saveWorkspace, clearWorkspace, toEngineProfile,
  findClient, findPeriod, activePeriod, addClient, addPeriod, switchPeriod, upsertPeriodProfile, renameClient,
  loadReview, saveReview,
} from './store.js'
import { TEMPLATES, importWorkbook, parseCsv } from '../engine/import.js'
import { recognizeFinanceTables } from '../engine/doc-parse.js'
import { readDocumentBrowser } from './doc-browser.js'
import { readXlsxBrowser, writeXlsxBrowser } from '../engine/xlsx-browser.js'
import { buildWorkbookSheets, exportTaxCsv } from '../engine/export.js'
import { renderBrief, renderReport, renderWorksheet } from '../engine/render.js'
import { computeAll } from '../engine/index.js'
import { nextPeriod, rollForwardFresh } from '../engine/carryforward.js'
import { fmt, pct } from '../engine/util.js'

/**
 * 模块 id = package.json 的 name。这是硬要求：
 * dsh-client-modules 用 packageName 建 boot graph 行，浏览器侧再拿这个 id
 * 去 Loader 里解析插件条目。对不上，面板整块不加载，而且不报错。
 * scripts/build-client.mjs 会把这里的值改写成 manifest 里的 name，两处永远一致。
 */
const PLUGIN_ID = 'dsh-taxscale'
const LANG = 'zh'
const t = (key) => DICT[LANG][key] ?? key

let cssInstalled = false
// 由 apply 注入的 DSH 会话服务（模块级，避免改变 slot 注册形态）
let hostUiWorkspace = null
function ensureCss() {
  if (cssInstalled || typeof document === 'undefined') return
  cssInstalled = true
  const style = document.createElement('style')
  style.setAttribute('data-plugin', PLUGIN_ID)
  style.textContent = CSS
  document.head.appendChild(style)
}

/* ────────────────────────── 小工具 ────────────────────────── */

function Kpi(props) {
  return h('div', { className: 'tx-kpi', 'data-tone': props.tone }, h('b', null, props.value), h('span', null, props.label))
}

function Field(props) {
  return h('label', { className: 'tx-field', style: props.span ? { gridColumn: `span ${props.span}` } : undefined },
    h('span', null, props.label),
    props.children)
}

function NumberInput(props) {
  return h('input', {
    type: 'number',
    inputMode: 'decimal',
    value: props.value ?? '',
    placeholder: props.placeholder || '0',
    onChange: (event) => props.onChange(event.target.value),
    step: props.step || '0.01',
    min: props.min,
  })
}

function TextInput(props) {
  return h('input', {
    type: 'text',
    value: props.value ?? '',
    placeholder: props.placeholder || '',
    onChange: (event) => props.onChange(event.target.value),
  })
}

function Select(props) {
  return h('select', {
    value: props.value,
    onChange: (event) => props.onChange(event.target.value),
  }, (props.options || []).map((option) => h('option', { key: option.value, value: option.value }, option.label)))
}

function Check(props) {
  return h('input', {
    type: 'checkbox',
    checked: props.checked === true,
    onChange: (event) => props.onChange(event.target.checked),
  })
}

function copyText(text) {
  return new Promise((resolve) => {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(() => resolve(true)).catch(() => resolve(fallbackCopy(text)))
        return
      }
    } catch {
      // 落到下面的退路
    }
    resolve(fallbackCopy(text))
  })
}

function fallbackCopy(text) {
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(area)
    return ok
  } catch {
    return false
  }
}

function downloadBytes(bytes, filename, mime) {
  const blob = new Blob([bytes], { type: mime })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

function downloadText(text, filename, mime) {
  downloadBytes(new TextEncoder().encode(text), filename, mime || 'text/markdown;charset=utf-8')
}

function stamp() {
  return new Date().toISOString().slice(0, 10).replace(/-/g, '')
}

function safeName(text) {
  return String(text || 'workspace').replace(/[\\/:*?"<>|]/g, '_').slice(0, 40)
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

/* ────────────────────────── 主组件 ────────────────────────── */

/**
 * 面板内对话框。webview 里 window.prompt/confirm 弹不出来（点了像没反应），
 * 所以客户/期间的新建、改名、结转确认一律走这个自定义对话框。
 * mode: 'prompt'（带输入框）| 'confirm'（只确认）。
 */
function Dialog(props) {
  const [value, setValue] = useState(props.defaultValue ?? '')
  const textRef = useRef(null)
  // text 模式挂载后自动聚焦并全选，用户直接 Ctrl+C 就能拿走
  useEffect(() => {
    if (props.mode === 'text' && textRef.current) {
      textRef.current.focus()
      textRef.current.select()
    }
  }, [props.mode])
  const empty = props.mode === 'prompt' && !String(value).trim()
  const ok = () => {
    if (empty) return
    props.onOk(props.mode === 'prompt' ? String(value).trim() : true)
  }
  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      props.onCancel()
    } else if (event.key === 'Enter' && props.mode !== 'text' && !empty) {
      event.stopPropagation()
      ok()
    }
    // 阻止 Enter/Esc 冒泡到背后的表单控件（否则会误触发触发按钮）
  }
  return h('div', {
    className: 'tx-modal-mask',
    onClick: props.onCancel,
    onKeyDown,
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': props.title || '对话框',
  },
    h('div', { className: 'tx-modal', onClick: (event) => event.stopPropagation(), onKeyDown },
      h('h3', null, props.title || ''),
      props.message ? h('p', { className: 'tx-hint' }, props.message) : null,
      props.mode === 'prompt'
        ? h('input', {
          type: 'text',
          autoFocus: true,
          value: value,
          placeholder: props.placeholder || '',
          onChange: (event) => setValue(event.target.value),
        })
        : null,
      empty ? h('p', { className: 'tx-hint', style: { color: 'var(--tx-danger)', marginTop: 6 } }, '请先填写名称') : null,
      props.mode === 'text'
        ? h('textarea', {
          ref: textRef,
          value: props.text || '',
          readOnly: true,
          style: { minHeight: 260, maxHeight: '50vh' },
          onFocus: (event) => event.target.select(),
        })
        : null,
      h('div', { className: 'tx-actions', style: { marginTop: 12, justifyContent: 'flex-end' } },
        props.mode === 'text'
          ? h('button', { type: 'button', onClick: props.onCancel }, '关闭')
          : h('button', { type: 'button', onClick: props.onCancel }, '取消'),
        props.mode !== 'text' && typeof props.onShowText === 'function'
          ? h('button', { type: 'button', onClick: props.onShowText }, '显示文本')
          : null,
        props.mode === 'text'
          ? null
          : h('button', { type: 'button', className: 'tx-primary', onClick: ok, disabled: empty }, props.confirmLabel || '确定'))))
}

function Workbench() {
  ensureCss()
  const uiWorkspace = hostUiWorkspace
  const [workspace, setWorkspace] = useState(() => loadWorkspace())
  const [tab, setTab] = useState('identity')
  const [toast, setToast] = useState('')
  const [dialog, setDialog] = useState(null)
  const [aiPrompt, setAiPrompt] = useState('')
  const fileRef = useRef(null)

  // 随改随存
  useEffect(() => {
    saveWorkspace(workspace)
  }, [workspace])

  // 活动期间：从 workspace 里取，profile 是它的一部分
  const period = activePeriod(workspace)
  const profile = period ? period.profile : emptyProfile()
  const clientId = workspace.active?.clientId
  const periodId = workspace.active?.periodId
  const client = findClient(workspace, clientId)

  // 结果永远现算，不缓存
  const engineProfile = useMemo(() => toEngineProfile(profile), [profile])
  const result = useMemo(() => computeAll(engineProfile), [engineProfile])

  // 复核留痕：跟着期间走
  const review = useMemo(() => (periodId ? loadReview(periodId) : null), [periodId])

  const flash = useCallback((message) => {
    setToast(message)
    setTimeout(() => setToast(''), 2200)
  }, [])

  /** 改活动期间的 profile 某一支。 */
  const update = useCallback((path, value) => {
    setWorkspace((current) => {
      const next = clone(current)
      const active = activePeriod(next)
      if (!active) return current
      const profileCopy = clone(active.profile)
      const keys = path.split('.')
      let cursor = profileCopy
      for (const key of keys.slice(0, -1)) {
        if (cursor[key] === undefined || cursor[key] === null) cursor[key] = {}
        cursor = cursor[key]
      }
      cursor[keys[keys.length - 1]] = value
      active.profile = profileCopy
      active.updatedAt = new Date().toISOString()
      return next
    })
  }, [])

  /** 对活动期间的 profile 做原地修改，写回 workspace。 */
  const mutateActiveProfile = useCallback((mutator) => {
    setWorkspace((current) => {
      const next = clone(current)
      const active = activePeriod(next)
      if (!active) return current
      const profileCopy = clone(active.profile)
      mutator(profileCopy)
      active.profile = profileCopy
      active.updatedAt = new Date().toISOString()
      return next
    })
  }, [])

  const updateRow = useCallback((path, index, key, value) => {
    mutateActiveProfile((profileCopy) => {
      const keys = path.split('.')
      let cursor = profileCopy
      for (const part of keys) {
        if (cursor[part] === undefined) cursor[part] = []
        cursor = cursor[part]
      }
      if (!Array.isArray(cursor)) return
      if (!cursor[index]) cursor[index] = {}
      cursor[index][key] = value
    })
  }, [mutateActiveProfile])

  const pushRow = useCallback((path, row) => {
    mutateActiveProfile((profileCopy) => {
      const keys = path.split('.')
      let cursor = profileCopy
      for (const part of keys.slice(0, -1)) {
        if (cursor[part] === undefined) cursor[part] = {}
        cursor = cursor[part]
      }
      const last = keys[keys.length - 1]
      if (!Array.isArray(cursor[last])) cursor[last] = []
      cursor[last].push(row)
    })
  }, [mutateActiveProfile])

  const removeRow = useCallback((path, index) => {
    mutateActiveProfile((profileCopy) => {
      const keys = path.split('.')
      let cursor = profileCopy
      for (const part of keys.slice(0, -1)) {
        if (cursor[part] === undefined) cursor[part] = {}
        cursor = cursor[part]
      }
      const last = keys[keys.length - 1]
      if (Array.isArray(cursor[last])) cursor[last].splice(index, 1)
    })
  }, [mutateActiveProfile])

  /* ── 导入 / 导出 ── */

  const onPickFile = useCallback(async (event) => {
    const file = event.target.files && event.target.files[0]
    event.target.value = ''
    if (!file) return
    try {
      let imported
      let sourceCount = 0
      let docText = ''

      if (/\.pdf$/i.test(file.name)) {
        // PDF 在 webview 里读不准中文编码/扫描件，明确引导走对话工具
        setDialog({
          mode: 'info',
          title: 'PDF 请用对话工具读取',
          message: '网页面板无法可靠解析 PDF 的中文编码与扫描件。请在对话里说「用 tax_read 读这个 PDF」，把路径给我，正文与表格都能抽出来。',
          confirmLabel: '知道了',
          onOk: () => {},
        })
        return
      } else if (/\.csv$/i.test(file.name)) {
        const text = await file.text()
        const table = parseCsv(text)
        const sheets = [{ name: 'CSV', rows: [table.header, ...table.rows.map((row) => table.header.map((key) => row[key] ?? ''))] }]
        const guessed = recognizeFinanceTables([sheets[0].rows], importWorkbook)
        imported = { patch: guessed.patch, warnings: guessed.note ? [guessed.note] : [] }
        sourceCount = 1
      } else if (/\.xlsx$/i.test(file.name)) {
        const bytes = new Uint8Array(await file.arrayBuffer())
        const parsed = await readXlsxBrowser(bytes)
        imported = importWorkbook(parsed.sheets)
        sourceCount = parsed.sheets.length
      } else if (/\.(docx|md|txt)$/i.test(file.name)) {
        const doc = await readDocumentBrowser(file)
        imported = { patch: doc.patch || { revenue: {}, stamps: [], statements: {} }, warnings: doc.warnings }
        sourceCount = doc.tables.length
        docText = doc.text
      } else {
        flash('支持 .xlsx / .csv / .docx / .md / .txt；PDF 请用对话工具')
        return
      }

      const patch = imported.patch || {}
      mutateActiveProfile((profileCopy) => {
        profileCopy.revenue.items = [...(profileCopy.revenue.items || []), ...(patch.revenue?.items || [])]
        profileCopy.revenue.inputs = [...(profileCopy.revenue.inputs || []), ...(patch.revenue?.inputs || [])]
        profileCopy.stamps = [...(profileCopy.stamps || []), ...(patch.stamps || [])]
        for (const [group, fields] of Object.entries(patch.statements || {})) {
          profileCopy.statements[group] = { ...(profileCopy.statements[group] || {}), ...fields }
        }
      })

      const totalRows = (patch.revenue?.items || []).length
        + (patch.revenue?.inputs || []).length
        + (patch.stamps || []).length
      flash(`读到 ${sourceCount} 张表、${totalRows} 行明细`)

      // 文档正文用对话框展示，可全选复制；表格数据已并入当期录入
      if (docText) {
        setDialog({
          mode: 'text',
          title: `文档正文 · ${file.name}`,
          message: '正文已抽取（文本框已全选）。其中能识别的财税表格已并入当前期间，请核对。',
          text: docText.length > 20000 ? `${docText.slice(0, 20000)}\n…（已截断）` : docText,
          onOk: () => {},
        })
      } else if (imported.warnings && imported.warnings.length > 0) {
        setToast(imported.warnings.join('；'))
        setTimeout(() => setToast(''), 6000)
      }
    } catch (error) {
      flash(`导入失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }, [flash, mutateActiveProfile])

  const onDownloadTemplate = useCallback((kind) => {
    const template = TEMPLATES[kind]
    if (!template) return
    const rows = [
      template.columns.map((column) => column.label),
      template.columns.map((column) => column.sample),
    ]
    const bytes = writeXlsxBrowser([{
      name: template.sheetName,
      headerRows: 1,
      columnWidths: template.columns.map((column) => column.width),
      rows,
    }])
    downloadBytes(bytes, `税衡模板-${template.title}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  }, [])

  // 文件名以所属期间为主：归档时一眼能认出是哪期，编制日期放最后。
  const exportBase = () => {
    const company = safeName(profile.meta.companyName)
    const period = safeName(profile.meta.period || '未填期间')
    return `${company}-${period}-${stamp()}`
  }

  const onExportXlsx = useCallback(() => {
    try {
      const bytes = writeXlsxBrowser(buildWorkbookSheets(result))
      downloadBytes(bytes, `税衡-${exportBase()}.xlsx`,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      flash('工作簿已导出')
    } catch (error) {
      flash(`导出失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }, [result, profile.meta.companyName, profile.meta.period, flash])

  const onExportCsv = useCallback(() => {
    const csv = exportTaxCsv(result)
    try {
      downloadText(csv, `税衡税额表-${exportBase()}.csv`, 'text/csv;charset=utf-8')
    } catch (error) {
      // 下载被拦也要让用户拿到数据：弹出可选中的 CSV 文本
      setDialog({
        mode: 'text',
        title: '浏览器拦下了下载',
        message: '文本框已全选，按 Ctrl+C 复制后粘到表格软件里，另存为 .csv 即可。',
        text: csv,
        onOk: () => {},
      })
      return
    }
    // 明确反馈，避免"点了没反应"
    setDialog({
      mode: 'info',
      title: '税额表 CSV 已导出',
      message: '文件已下载。若没找到，点「显示文本」手动复制后另存为 .csv。',
      text: csv,
      onShowText: () => setDialog({
        mode: 'text', title: '手动复制 CSV',
        message: '文本框已全选，按 Ctrl+C 复制后粘到表格软件里。',
        text: csv, onOk: () => {},
      }),
      onOk: () => {},
    })
  }, [result, profile.meta.companyName, profile.meta.period])

  const onCopy = useCallback(async (kind) => {
    const text = kind === 'brief' ? renderBrief(result)
      : kind === 'worksheet' ? renderWorksheet(result)
        : renderReport(result)
    const ok = await copyText(text)
    if (ok) {
      // P1-1：报告说复制按钮「点了没反应」。弹一个明确的确认框，
      // 并提供「显示文本」兜底——webview 的剪贴板 API 不稳定，用户至少能手动拿到文本。
      setDialog({
        mode: 'info',
        title: kind === 'brief' ? '简报已复制' : kind === 'worksheet' ? '底稿已复制' : '报告已复制',
        message: `${t('copied')}　共 ${text.length} 字。若粘贴框里没有内容，点「显示文本」手动复制。`,
        confirmLabel: '知道了',
        text,
        onShowText: () => setDialog({
          mode: 'text',
          title: '手动复制',
          message: '文本框已全选，按 Ctrl+C 复制后粘到对话里。',
          text,
          onOk: () => {},
        }),
        onOk: () => {},
      })
    } else {
      setDialog({
        mode: 'text',
        title: '自动复制失败，请手动复制',
        message: '浏览器没给剪贴板权限。文本框已全选，按 Ctrl+C 复制后粘到对话里。',
        text,
        onOk: () => {},
      })
    }
  }, [result])

  /**
   * AI 复核：把用户的问题 + 本期测算简报预填到一个新会话的草稿里，
   * 由用户自己按发送。绝不自动发——避免未经确认地调用模型、扣积分。
   */
  const onSendToAi = useCallback(() => {
    const brief = renderBrief(result)
    const question = String(aiPrompt || '').trim()
      || '请按 tax-filing 的六步复核这份测算：指出算错的口径、漏算的税种，以及能合规优化的地方。'
    const prompt = `${question}\n\n—— 以下是本期测算数据 ——\n${brief}`
    if (!uiWorkspace || typeof uiWorkspace.startSession !== 'function') {
      // 没有会话服务：降级为复制，让用户手动粘进对话
      copyText(prompt).then((ok) => flash(ok ? '已复制问题与测算数据，请粘进对话发送' : '复制失败，请手动选择文本'))
      return
    }
    setDialog({
      mode: 'confirm',
      title: '发给 AI 复核',
      message: '会把你的问题和本期测算简报填进一个新会话的草稿里，不会自动发送、不会扣积分。确认后你在对话里按发送即可。',
      confirmLabel: '确认，填进新会话',
      onOk: () => {
        try {
          uiWorkspace.startSession(undefined, { prompt, whenDraftExists: 'append' })
          flash('已填进新会话草稿，去对话里按发送')
        } catch (error) {
          flash(`发起失败：${error instanceof Error ? error.message : String(error)}，已为你复制文本`)
          copyText(prompt)
        }
      },
    })
  }, [result, aiPrompt, uiWorkspace, flash])

  const onClear = useCallback(() => {
    setDialog({
      mode: 'confirm',
      title: '清空本次录入',
      message: t('clearConfirm'),
      confirmLabel: '确认清空',
      onOk: () => {
        // 只清空当前期间的录入，不删客户和期间结构
        mutateActiveProfile((profileCopy) => {
          const fresh = emptyProfile()
          fresh.meta = profileCopy.meta // 保留企业名、期间、编制人
          Object.keys(profileCopy).forEach((key) => {
            if (key !== 'meta') profileCopy[key] = fresh[key]
          })
        })
        flash('已清空本期间录入')
      },
    })
  }, [flash, mutateActiveProfile, t])

  /* ── 客户与期间 ── */

  const onAddClient = useCallback(() => {
    setDialog({
      mode: 'prompt',
      title: '新建客户',
      message: '一个客户下可以有多个申报期间，各自独立保存。',
      placeholder: '如：某某科技有限公司',
      onOk: (name) => {
        if (!name) return
        const { workspace: next, clientId: newId } = addClient(workspace, name)
        setWorkspace(next)
        const newClient = findClient(next, newId)
        const newPeriod = newClient?.periods?.[0]
        if (newPeriod) {
          setWorkspace((current) => upsertPeriodProfile(current, newId, newPeriod.id, {
            ...newPeriod.profile,
            meta: { ...newPeriod.profile.meta, companyName: name, period: newPeriod.label || newPeriod.profile.meta.period },
          }))
        }
        flash('已新建客户')
      },
    })
  }, [workspace, flash])

  const onAddPeriod = useCallback(() => {
    if (!clientId) return
    setDialog({
      mode: 'prompt',
      title: '新建期间',
      message: '建议按 2026-Q4 或 2026-11 的格式填，方便结转时自动识别跨年。',
      placeholder: '如：2026-Q4',
      defaultValue: nextPeriod(profile.meta.period) || '',
      onOk: (label) => {
        if (!label) return
        const { workspace: next } = addPeriod(workspace, clientId, label, profile)
        setWorkspace(next)
        flash(`已新建期间 ${label}：企业名、行业、身份、人数、资产等客户级信息已继承，收入合同等发生额从零开始`)
      },
    })
  }, [workspace, clientId, profile, flash])

  const onSwitchClient = useCallback((nextClientId) => {
    const client = findClient(workspace, nextClientId)
    if (!client) return
    setWorkspace(switchPeriod(workspace, nextClientId, client.periods[0]?.id))
    flash(`已切到客户「${client.name || '未命名'}」：各客户的数据分开存，切回来还在。`)
  }, [workspace, flash])

  const onSwitchPeriod = useCallback((nextPeriodId) => {
    setWorkspace(switchPeriod(workspace, clientId, nextPeriodId))
    const label = findClient(workspace, clientId)?.periods?.find((p) => p.id === nextPeriodId)?.label
    flash(`已切到期间「${label || '未命名'}」：各期间的录入分开存。`)
  }, [workspace, clientId, flash])

  const onRenameClient = useCallback(() => {
    if (!clientId) return
    setDialog({
      mode: 'prompt',
      title: '客户改名',
      message: '只改显示名，不动这个客户的收入和其他数据。',
      placeholder: '客户名称',
      defaultValue: client?.name || '',
      onOk: (name) => {
        if (!name) return
        setWorkspace(renameClient(workspace, clientId, name))
        flash('已改名')
      },
    })
  }, [workspace, clientId, client, flash])

  const doRollForward = useCallback(() => {
    const nextLabel = nextPeriod(profile.meta.period)
    const nextProfile = rollForwardFresh(profile, result, nextLabel)
    // 新期间放进同一客户
    const { workspace: afterAdd, periodId: newPeriodId } = addPeriod(workspace, clientId, nextLabel)
    const ws = upsertPeriodProfile(afterAdd, clientId, newPeriodId, nextProfile)
    setWorkspace(ws)

    // 结转附带的提醒（如亏损年限）要亮出来，不能静默存进 profile
    const notes = nextProfile.carryNotes || []
    // carryNotes 是一次性提醒，不随 profile 一直挂着
    delete nextProfile.carryNotes
    const ws2 = upsertPeriodProfile(ws, clientId, newPeriodId, nextProfile)
    setWorkspace(ws2)

    if (notes.length > 0) {
      setToast(`${t('rollDone')}　${notes.join('　')}`)
      setTimeout(() => setToast(''), 6000)
    } else {
      flash(t('rollDone'))
    }
  }, [clientId, profile, result, workspace, flash])

  const onRollForward = useCallback(() => {
    if (!clientId || !periodId) return
    setDialog({
      mode: 'confirm',
      title: '结转到下一期',
      message: t('rollConfirm'),
      confirmLabel: '确认结转',
      onOk: () => doRollForward(),
    })
  }, [clientId, periodId, t, doRollForward])

  const onSaveReview = useCallback((draft) => {
    if (!periodId) return
    saveReview(periodId, draft)
    // 触发 re-render 让复核区刷新
    setWorkspace((current) => ({ ...current }))
    flash('复核已记录')
  }, [periodId])

  /* ── 渲染 ── */

  const tabs = [
    { key: 'identity', label: t('tabProfile') },
    { key: 'revenue', label: t('tabRevenue') },
    { key: 'tax', label: t('tabTax') },
    { key: 'recon', label: t('tabRecon') },
    { key: 'report', label: t('tabReport') },
    { key: 'ai', label: t('tabAi') },
  ]

  return h('div', { className: 'tx-root' },
    h('div', { className: 'tx' },
    h('div', { className: 'tx-head' },
      h('div', null,
        h('h1', null, t('title')),
        h('p', { className: 'tx-sub' }, t('subtitle'))),
      h('div', { className: 'tx-actions' },
        h('button', { type: 'button', onClick: () => onCopy('brief'), className: 'tx-primary' }, t('copyBrief')),
        h('button', { type: 'button', onClick: onExportXlsx }, t('exportXlsx')),
        h('button', { type: 'button', onClick: () => fileRef.current && fileRef.current.click() }, t('import')),
        h('input', {
          ref: fileRef,
          type: 'file',
          accept: '.xlsx,.csv,.docx,.md,.txt,.pdf',
          style: { display: 'none' },
          onChange: onPickFile,
        }))),

    h('p', { className: 'tx-hint', style: { marginBottom: 10 } }, t('importHint')),

    h('div', { className: 'tx-tabs' }, tabs.map((item) => h('button', {
      key: item.key,
      type: 'button',
      'data-on': tab === item.key ? 'true' : 'false',
      onClick: () => setTab(item.key),
    }, item.label))),

    // 客户 / 期间切换条
    h('section', { className: 'tx-card', style: { marginBottom: 12 } },
      h('header', null, h('h2', null, '客户与期间')),
      h('div', { className: 'tx-grid', style: { alignItems: 'end' } },
        h(Field, { label: t('clientLabel') }, h(Select, {
          value: clientId || '',
          onChange: onSwitchClient,
          options: (workspace.clients || []).map((item) => ({ value: item.id, label: item.name || '未命名客户' })),
        })),
        h(Field, { label: t('periodLabel') }, h(Select, {
          value: periodId || '',
          onChange: onSwitchPeriod,
          options: (client?.periods || []).map((item) => ({ value: item.id, label: item.label || '未命名期间' })),
        })),
        h(Field, { label: '操作' }, h('div', { className: 'tx-actions' },
          h('button', { type: 'button', onClick: onRenameClient }, '改名'),
          h('button', { type: 'button', onClick: onAddClient }, t('addClient')),
          h('button', { type: 'button', onClick: onAddPeriod }, t('addPeriod')),
          h('button', {
            type: 'button',
            className: 'tx-primary',
            onClick: onRollForward,
            disabled: !profile.meta.period || !nextPeriod(profile.meta.period),
          }, t('rollNext'))))),
      h('p', { className: 'tx-hint' }, t('dataPrivacy'))),

    tab === 'identity' ? renderIdentity() : null,
    tab === 'revenue' ? renderRevenue() : null,
    tab === 'tax' ? renderTax() : null,
    tab === 'recon' ? renderRecon() : null,
    tab === 'report' ? renderReportTab() : null,
    tab === 'ai' ? renderAi() : null,

    h('div', { className: 'tx-fixed' },
      `${t('fixedLine')}　`,
      h('span', null, `${t('policyAsOf')} ${result.policyAsOf}。${t('fixedNote')}`)),

    toast ? h('div', { className: 'tx-toast' }, toast) : null
    ),

    dialog ? h(Dialog, {
      mode: dialog.mode,
      title: dialog.title,
      message: dialog.message,
      placeholder: dialog.placeholder,
      defaultValue: dialog.defaultValue,
      confirmLabel: dialog.confirmLabel,
      text: dialog.text,
      onShowText: dialog.onShowText,
      onOk: (value) => { setDialog(null); dialog.onOk(value) },
      onCancel: () => setDialog(null),
    }) : null)


  /* ───── ① 身份 ───── */
  function renderIdentity() {
    const identity = profile.identity
    return h('div', null,
      h('section', { className: 'tx-card' },
        h('header', null, h('h2', null, t('tabProfile'))),
        h('div', { className: 'tx-grid' },
          h(Field, { label: t('companyName'), span: 2 }, h(TextInput, {
            value: profile.meta.companyName,
            placeholder: '例如：杭州某某科技有限公司',
            onChange: (value) => update('meta.companyName', value),
          })),
          h(Field, { label: t('period') }, h(TextInput, {
            value: profile.meta.period,
            placeholder: '2026-Q4 或 2026-11',
            onChange: (value) => update('meta.period', value),
          })),
          h(Field, { label: t('preparer') }, h(TextInput, {
            value: profile.meta.preparer,
            placeholder: '',
            onChange: (value) => update('meta.preparer', value),
          })),
          h(Field, { label: t('industry') }, h(TextInput, {
            value: identity.industry,
            placeholder: '如：软件和信息技术服务',
            onChange: (value) => update('identity.industry', value),
          })),
          h(Field, { label: t('taxpayer') }, h(Select, {
            value: identity.taxpayer,
            onChange: (value) => {
              if (value === identity.taxpayer) return
              update('identity.taxpayer', value)
              flash('身份已切换：小规模填的收入行与一般纳税人填的销项/进项是分开存的，切回来还在，不是数据丢了。')
            },
            options: [
              { value: 'small', label: t('taxpayerSmall') },
              { value: 'general', label: t('taxpayerGeneral') },
            ],
          })),
          h(Field, { label: t('cycle') }, h(Select, {
            value: identity.cycle,
            onChange: (value) => update('identity.cycle', value),
            options: [
              { value: 'quarter', label: t('cycleQuarter') },
              { value: 'month', label: t('cycleMonth') },
            ],
          })),
          h(Field, { label: t('cityLevel') }, h(Select, {
            value: identity.cityLevel,
            onChange: (value) => update('identity.cityLevel', value),
            options: [
              { value: 'city', label: t('cityCity') },
              { value: 'county', label: t('cityCounty') },
              { value: 'other', label: t('cityOther') },
            ],
          })),
          h(Field, { label: t('employeeCount') }, h(NumberInput, {
            value: identity.employeeCount,
            step: '1',
            onChange: (value) => update('identity.employeeCount', value),
          })),
          h(Field, { label: t('assetTotal') }, h(NumberInput, {
            value: identity.assetTotal,
            onChange: (value) => update('identity.assetTotal', value),
          })))),
      h('section', { className: 'tx-card' },
        h('header', null, h('h2', null, '资格与优惠')),
        h('div', { className: 'tx-grid' },
          h('label', { className: 'tx-field' }, h('span', null, t('highTech')),
            h('div', null, h(Check, { checked: identity.highTech, onChange: (value) => update('identity.highTech', value) }))),
          h('label', { className: 'tx-field' }, h('span', null, t('restricted')),
            h('div', null, h(Check, { checked: identity.restrictedIndustry, onChange: (value) => update('identity.restrictedIndustry', value) }))),
          h('label', { className: 'tx-field' }, h('span', null, t('halve')),
            h('div', null, h(Check, { checked: profile.halve, onChange: (value) => update('halve', value) }))),
          h('label', { className: 'tx-field' }, h('span', null, '做汇算清缴（不只是预缴）'),
            h('div', null, h(Check, { checked: profile.citAnnual, onChange: (value) => update('citAnnual', value) })))),
        h('p', { className: 'tx-hint' }, t('halveNote'))),
      h('div', { className: 'tx-kpis' },
        h(Kpi, { label: t('totalPayable'), value: fmt(result.totals.payable), tone: 'accent' }),
        h(Kpi, { label: t('grossTax'), value: fmt(result.totals.gross) }),
        h(Kpi, { label: t('reliefTotal'), value: fmt(result.totals.relief), tone: result.totals.relief > 0 ? 'good' : undefined }),
        h(Kpi, {
          label: '勾稽',
          value: result.reconciliation.summary.total === 0 ? '—' : `${result.reconciliation.summary.high} 高危`,
          tone: result.reconciliation.summary.high > 0 ? 'bad' : (result.reconciliation.summary.warned > 0 ? 'warn' : 'good'),
        })))
  }

  /* ───── ② 收入 ───── */
  function renderRevenue() {
    const isSmall = profile.identity.taxpayer !== 'general'
    return h('div', null,
      h('section', { className: 'tx-card' },
        h('header', null,
          h('h2', null, isSmall ? t('items') : t('outputs')),
          h('div', { className: 'tx-actions' },
            isSmall
              ? h('button', { type: 'button', onClick: () => pushRow('revenue.items', { name: '', amount: '', inclusive: false, rate: '1%', specialInvoice: false, category: '' }) }, t('addItem'))
              : h('button', { type: 'button', onClick: () => pushRow('revenue.outputs', { name: '', net: '', rate: '13%' }) }, t('addItem')),
            h('button', { type: 'button', onClick: () => onDownloadTemplate(isSmall ? 'revenue' : 'input') }, t('downloadTemplate')))),
        isSmall ? renderSmallItems() : renderOutputs(),
        h('p', { className: 'tx-hint' }, `${t('thresholdHint')} ${t('specialHint')}`)),

      isSmall ? null : h('section', { className: 'tx-card' },
        h('header', null,
          h('h2', null, t('inputs')),
          h('div', { className: 'tx-actions' },
            h('button', {
              type: 'button',
              onClick: () => pushRow('revenue.inputs', { name: '', net: '', rate: '13%', nonDeductible: '', reason: '' }),
            }, t('addInput')),
            h('button', { type: 'button', onClick: () => onDownloadTemplate('input') }, t('downloadTemplate')))),
        renderInputs(),
        h('div', { className: 'tx-grid', style: { marginTop: 10 } },
          h(Field, { label: t('carryForward') }, h(NumberInput, {
            value: profile.revenue.carryForward,
            onChange: (value) => update('revenue.carryForward', value),
          })),
          h(Field, { label: t('addDeductionRate') }, h(NumberInput, {
            value: profile.revenue.addDeductionRate,
            placeholder: '如 5 表示 5%',
            onChange: (value) => update('revenue.addDeductionRate', value),
          })))),

      h('section', { className: 'tx-card' },
        h('header', null,
          h('h2', null, t('stamps')),
          h('div', { className: 'tx-actions' },
            h('button', { type: 'button', onClick: () => pushRow('stamps', { kind: 'sale', amount: '', vatSeparated: true, vatAmount: '' }) }, t('addStamp')),
            h('button', { type: 'button', onClick: () => onDownloadTemplate('stamp') }, t('downloadTemplate')))),
        renderStamps(),
        h('p', { className: 'tx-hint' }, '合同明确列明增值税款的，计税依据不含税款。一行字的差别，租赁合同能差上千元。')),

      h('section', { className: 'tx-card' },
        h('header', null, h('h2', null, '其他税种（有就填，没有留空）')),
        renderOthers()),

      h('section', { className: 'tx-card' },
        h('header', null, h('h2', null, '工资与个税')),
        renderPayroll()))
  }

  function renderSmallItems() {
    const items = profile.revenue.items || []
    if (items.length === 0) return h('div', { className: 'tx-empty' }, t('itemsEmpty'))
    return h('div', null, items.map((row, index) => h('div', { className: 'tx-row', key: index },
      h(Field, { label: t('itemName') }, h(TextInput, { value: row.name, onChange: (value) => updateRow('revenue.items', index, 'name', value) })),
      h(Field, { label: t('amount') }, h(NumberInput, { value: row.amount, onChange: (value) => updateRow('revenue.items', index, 'amount', value) })),
      h(Field, { label: t('rate') }, h(Select, {
        value: row.rate || '1%',
        onChange: (value) => updateRow('revenue.items', index, 'rate', value),
        options: [
          { value: '1%', label: '1%（减按）' },
          { value: '3%', label: '3%' },
          { value: '5%', label: '5%（老项目）' },
        ],
      })),
      h(Field, { label: t('inclusive') }, h(Check, { checked: row.inclusive, onChange: (value) => updateRow('revenue.items', index, 'inclusive', value) })),
      h(Field, { label: t('special') }, h(Check, { checked: row.specialInvoice, onChange: (value) => updateRow('revenue.items', index, 'specialInvoice', value) })),
      h('button', { type: 'button', className: 'tx-ghost tx-danger', onClick: () => removeRow('revenue.items', index) }, t('remove')))))
  }

  function renderOutputs() {
    const rows = profile.revenue.outputs || []
    if (rows.length === 0) return h('div', { className: 'tx-empty' }, t('itemsEmpty'))
    return h('div', null, rows.map((row, index) => h('div', { className: 'tx-row-5 tx-row', key: index },
      h(Field, { label: t('itemName') }, h(TextInput, { value: row.name, onChange: (value) => updateRow('revenue.outputs', index, 'name', value) })),
      h(Field, { label: '不含税销售额' }, h(NumberInput, { value: row.net, onChange: (value) => updateRow('revenue.outputs', index, 'net', value) })),
      h(Field, { label: t('inputRate') }, h(Select, {
        value: row.rate || '13%',
        onChange: (value) => updateRow('revenue.outputs', index, 'rate', value),
        options: [
          { value: '13%', label: '13%' },
          { value: '9%', label: '9%' },
          { value: '6%', label: '6%' },
          { value: '0%', label: '0%' },
        ],
      })),
      h(Field, { label: '销项税额' }, h('div', { style: { fontSize: 13, paddingTop: 6 } }, fmt(Number(row.net) * Number(String(row.rate || '13%').replace('%', '')) / 100))),
      h('button', { type: 'button', className: 'tx-ghost tx-danger', onClick: () => removeRow('revenue.outputs', index) }, t('remove')))))
  }

  function renderInputs() {
    const rows = profile.revenue.inputs || []
    if (rows.length === 0) return h('div', { className: 'tx-empty' }, '还没有进项。一般纳税人填了销项不填进项，会算出一个虚高的应纳额。')
    return h('div', null, rows.map((row, index) => h('div', { className: 'tx-row', key: index },
      h(Field, { label: t('itemName') }, h(TextInput, { value: row.name, onChange: (value) => updateRow('revenue.inputs', index, 'name', value) })),
      h(Field, { label: '不含税金额' }, h(NumberInput, { value: row.net, onChange: (value) => updateRow('revenue.inputs', index, 'net', value) })),
      h(Field, { label: t('inputRate') }, h(Select, {
        value: row.rate || '13%',
        onChange: (value) => updateRow('revenue.inputs', index, 'rate', value),
        options: [
          { value: '13%', label: '13%' },
          { value: '9%', label: '9%' },
          { value: '6%', label: '6%' },
          { value: '3%', label: '3%' },
          { value: '1%', label: '1%' },
          { value: 'calc', label: '计算抵扣' },
        ],
      })),
      h(Field, { label: t('blocked') }, h(NumberInput, { value: row.nonDeductible, onChange: (value) => updateRow('revenue.inputs', index, 'nonDeductible', value) })),
      h(Field, { label: t('reason') }, h(TextInput, { value: row.reason, placeholder: '集体福利/免税项目', onChange: (value) => updateRow('revenue.inputs', index, 'reason', value) })),
      h('button', { type: 'button', className: 'tx-ghost tx-danger', onClick: () => removeRow('revenue.inputs', index) }, t('remove')))))
  }

  function renderStamps() {
    const rows = profile.stamps || []
    if (rows.length === 0) return h('div', { className: 'tx-empty' }, '还没有合同。印花税是最容易漏缴的小税种，金额小但漏缴率高。')
    const kinds = [
      { value: 'sale', label: '买卖合同 0.3‰' },
      { value: 'contract', label: '承揽合同 0.3‰' },
      { value: 'construction', label: '建设工程合同 0.3‰' },
      { value: 'transport', label: '运输合同 0.3‰' },
      { value: 'technology', label: '技术合同 0.3‰' },
      { value: 'lease', label: '租赁合同 1‰' },
      { value: 'loan', label: '借款合同 0.05‰' },
      { value: 'book', label: '营业账簿 0.25‰' },
      { value: 'equityTransfer', label: '股权转让 0.5‰' },
      { value: 'ipTransfer', label: '知识产权转让 0.3‰' },
    ]
    return h('div', null, rows.map((row, index) => h('div', null,
      h('div', { className: 'tx-row-4 tx-row', key: index },
        h(Field, { label: t('stampKind') }, h(Select, {
          value: row.kind || 'sale',
          onChange: (value) => updateRow('stamps', index, 'kind', value),
          options: kinds,
        })),
        h(Field, { label: `${t('stampAmount')}（含税填含税额）` }, h(NumberInput, { value: row.amount, onChange: (value) => updateRow('stamps', index, 'amount', value) })),
        h(Field, { label: t('vatSeparated') }, h(Check, { checked: row.vatSeparated, onChange: (value) => updateRow('stamps', index, 'vatSeparated', value) })),
        h('button', { type: 'button', className: 'tx-ghost tx-danger', onClick: () => removeRow('stamps', index) }, t('remove'))),
      row.vatSeparated
        ? h('div', { className: 'tx-grid', style: { marginTop: 4, marginBottom: 8 } },
          h(Field, { label: '合同列明的增值税额' }, h(NumberInput, {
            value: row.vatAmount,
            placeholder: '按合同上实际写明的税额填，不填则按含税额全额计税',
            onChange: (value) => updateRow('stamps', index, 'vatAmount', value),
          })))
        : null)))
  }

  function renderOthers() {
    const property = profile.property || { fromValue: {}, fromRent: [] }
    const landUse = profile.landUse || []
    const lat = profile.lat || {}
    return h('div', null,
      h('h3', null, '房产税'),
      h('div', { className: 'tx-grid' },
        h(Field, { label: '房产原值（含地价）' }, h(NumberInput, {
          value: property.fromValue?.originalValue,
          onChange: (value) => update('property.fromValue.originalValue', value),
        })),
        h(Field, { label: '扣除比例 %' }, h(NumberInput, {
          value: property.fromValue?.deductRate,
          placeholder: '默认 30',
          onChange: (value) => update('property.fromValue.deductRate', value),
        })),
        h(Field, { label: '计征月份' }, h(NumberInput, {
          value: property.fromValue?.months,
          placeholder: '默认 12',
          step: '1',
          onChange: (value) => update('property.fromValue.months', value),
        })),
        h(Field, { label: '原值已含地价' }, h(Check, {
          checked: property.fromValue?.landIncluded !== false,
          onChange: (value) => update('property.fromValue.landIncluded', value),
        }))),

      h('h3', { style: { marginTop: 12 } }, '城镇土地使用税'),
      h('div', { className: 'tx-row-4 tx-row' },
        h(Field, { label: '土地名称' }, h(TextInput, {
          value: landUse[0]?.name || '',
          onChange: (value) => {
            if (landUse.length === 0) pushRow('landUse', { name: value, area: '', unitTax: '', months: 12 })
            else updateRow('landUse', 0, 'name', value)
          },
        })),
        h(Field, { label: '面积（㎡）' }, h(NumberInput, {
          value: landUse[0]?.area || '',
          onChange: (value) => {
            if (landUse.length === 0) pushRow('landUse', { name: '', area: value, unitTax: '', months: 12 })
            else updateRow('landUse', 0, 'area', value)
          },
        })),
        h(Field, { label: '单位税额（元/㎡·年）' }, h(NumberInput, {
          value: landUse[0]?.unitTax || '',
          onChange: (value) => {
            if (landUse.length === 0) pushRow('landUse', { name: '', area: '', unitTax: value, months: 12 })
            else updateRow('landUse', 0, 'unitTax', value)
          },
        })),
        h('span', null)),

      h('h3', { style: { marginTop: 12 } }, '土地增值税'),
      h('div', { className: 'tx-grid' },
        h(Field, { label: '转让收入（不含增值税）' }, h(NumberInput, { value: lat.transferIncome, onChange: (value) => update('lat.transferIncome', value) })),
        h(Field, { label: '扣除项目合计' }, h(NumberInput, { value: lat.deductible, onChange: (value) => update('lat.deductible', value) })),
        h(Field, { label: '普通住宅' }, h(Check, { checked: lat.ordinaryHousing, onChange: (value) => update('lat.ordinaryHousing', value) })),
        h(Field, { label: '旧房转让' }, h(Check, { checked: lat.oldHouse, onChange: (value) => update('lat.oldHouse', value) }))))
  }

  function renderPayroll() {
    const payroll = profile.payroll || {}
    const specialKeys = [
      { key: 'infant', label: '婴幼儿照护 2000/孩' },
      { key: 'education', label: '子女教育 2000/孩' },
      { key: 'continuing', label: '继续教育 400' },
      { key: 'housingLoan', label: '房贷款利息 1000' },
      { key: 'housingRent', label: '住房租金 1500' },
      { key: 'elderly', label: '赡养老人 3000' },
    ]
    return h('div', null,
      h('div', { className: 'tx-grid' },
        h(Field, { label: '本年度第几个月' }, h(NumberInput, { value: payroll.month, step: '1', min: '1', onChange: (value) => update('payroll.month', value) })),
        h(Field, { label: '本月工资收入' }, h(NumberInput, { value: payroll.monthlyIncome, onChange: (value) => update('payroll.monthlyIncome', value) })),
        h(Field, { label: '累计专项扣除（三险一金）' }, h(NumberInput, { value: payroll.cumulativeSpecial, onChange: (value) => update('payroll.cumulativeSpecial', value) })),
        h(Field, { label: '累计已预扣预缴' }, h(NumberInput, { value: payroll.cumulativePrepaid, onChange: (value) => update('payroll.cumulativePrepaid', value) })),
        h(Field, { label: '年终奖金额' }, h(NumberInput, { value: payroll.bonus, onChange: (value) => update('payroll.bonus', value) })),
        h(Field, { label: '不含奖金的年度应纳税所得额' }, h(NumberInput, { value: payroll.annualTaxable, onChange: (value) => update('payroll.annualTaxable', value) }))),

      h('h3', { style: { marginTop: 12 } }, '专项附加扣除（勾选即按月计）'),
      h('div', { className: 'tx-grid' }, specialKeys.map((item) => h('label', { className: 'tx-field', key: item.key },
        h('span', null, item.label),
        h(Check, {
          checked: Boolean(payroll.specialAddItems && payroll.specialAddItems[item.key]),
          onChange: (checked) => {
            const next = { ...(payroll.specialAddItems || {}) }
            if (checked) next[item.key] = { count: 1, share: 1 }
            else delete next[item.key]
            update('payroll.specialAddItems', next)
          },
        })))),
      h('p', { className: 'tx-hint' }, '住房贷款利息与住房租金不可同时享受；婴幼儿照护与子女教育是父母各 50% 或一方 100%，一年内不得变更。'))
  }

  /* ───── ③ 税额表 ───── */
  function renderTax() {
    return h('div', null,
      h('div', { className: 'tx-kpis' },
        h(Kpi, { label: t('totalPayable'), value: fmt(result.totals.payable), tone: 'accent' }),
        h(Kpi, { label: t('grossTax'), value: fmt(result.totals.gross) }),
        h(Kpi, { label: t('reliefTotal'), value: fmt(result.totals.relief), tone: result.totals.relief > 0 ? 'good' : undefined }),
        h(Kpi, { label: '税种数', value: String(result.taxCount ?? result.composition.length) })),

      h('section', { className: 'tx-card' },
        h('header', null, h('h2', null, '税额表')),
        h('div', { className: 'tx-scroll' },
          h('table', { className: 'tx-table' },
            h('thead', null, h('tr', null,
              h('th', null, t('lineTax')),
              h('th', null, t('lineItem')),
              h('th', { className: 'num' }, t('lineBasis')),
              h('th', null, t('lineRate')),
              h('th', { className: 'num' }, t('lineGross')),
              h('th', { className: 'num' }, t('lineRelief')),
              h('th', { className: 'num' }, t('linePayable')))),
            h('tbody', null,
              result.lines
                .filter((line) => !(line.component !== true
                  && line.gross === 0 && line.relief === 0 && line.payable === 0
                  && /应纳税所得额/.test(line.item)))
                .map((line, index) => h('tr', { key: index, style: line.component === true ? { color: 'var(--tx-muted)' } : undefined },
                  h('td', null, line.component === true ? `${line.tax}（过程）` : line.tax),
                  h('td', null, line.item),
                  h('td', { className: 'num' }, fmt(line.basis)),
                  h('td', null, line.rateNote || (line.rate !== null ? pct(line.rate) : '—')),
                  h('td', { className: 'num' }, fmt(line.gross)),
                  h('td', { className: 'num' }, fmt(line.relief)),
                  h('td', { className: 'num' }, fmt(line.payable)))),
              h('tr', { className: 'sum' },
                h('td', { colSpan: 4 }, '合计'),
                h('td', { className: 'num' }, fmt(result.totals.gross)),
                h('td', { className: 'num' }, fmt(result.totals.relief)),
                h('td', { className: 'num' }, fmt(result.totals.payable))))))),

      result.composition.length > 0 ? h('section', { className: 'tx-card' },
        h('header', null, h('h2', null, t('composition'))),
        h('div', { className: 'tx-scroll' },
          h('table', { className: 'tx-table' },
            h('thead', null, h('tr', null, h('th', null, '税种'), h('th', { className: 'num' }, '金额'), h('th', { className: 'num' }, '占比'))),
            h('tbody', null, result.composition.map((row) => h('tr', { key: row.tax },
              h('td', null, row.tax),
              h('td', { className: 'num' }, fmt(row.amount)),
              h('td', { className: 'num' }, pct(row.share)))))))) : null,

      h('section', { className: 'tx-card' },
        h('header', null, h('h2', null, t('steps'))),
        h('div', { className: 'tx-steps' }, result.steps.map((step) => h('div', { className: 'tx-step', key: step.step },
          h('b', null, `第 ${step.step} 步 · ${step.title}`),
          h('ul', null, step.facts.filter(Boolean).map((fact, index) => h('li', { key: index }, fact)),
            (step.warn || []).map((warn, index) => h('li', { key: `w${index}`, style: { color: 'var(--tx-danger)' } }, `⚠️ ${warn}`))))))),

      result.warnings.length > 0 ? h('section', { className: 'tx-card' },
        h('header', null, h('h2', null, t('warnings'))),
        h('div', { className: 'tx-warnbox' },
          h('ol', null, result.warnings.map((warn, index) => h('li', { key: index }, warn))))) : null,

      h('section', { className: 'tx-card' },
        h('header', null, h('h2', null, '导出')),
        h('div', { className: 'tx-actions' },
          h('button', { type: 'button', onClick: onExportXlsx, className: 'tx-primary' }, t('exportXlsx')),
          h('button', { type: 'button', onClick: onExportCsv }, t('exportCsv')),
          h('button', { type: 'button', onClick: () => onCopy('worksheet') }, t('copyWorksheet')),
          h('button', { type: 'button', onClick: () => onCopy('brief'), className: 'tx-primary' }, t('copyBrief')))))
  }

  /* ───── ④ 勾稽 ───── */
  function renderRecon() {
    const findings = result.reconciliation.findings
    const summary = result.reconciliation.summary
    const st = profile.statements

    return h('div', null,
      h('section', { className: 'tx-card' },
        h('header', null, h('h2', null, t('tabRecon'))),
        h('p', { className: 'tx-finding-hint tx-note' }, t('reconHint')),
        h('div', { className: 'tx-grid' },
          h(Field, { label: '利润表·营业收入' }, h(NumberInput, { value: st.income.revenue, onChange: (value) => update('statements.income.revenue', value) })),
          h(Field, { label: '利润表·营业成本' }, h(NumberInput, { value: st.income.cost, onChange: (value) => update('statements.income.cost', value) })),
          h(Field, { label: '利润表·利润总额' }, h(NumberInput, { value: st.income.totalProfit, onChange: (value) => update('statements.income.totalProfit', value) })),
          h(Field, { label: '增值税申报销售额' }, h(NumberInput, { value: st.vatDeclared.declaredSales, onChange: (value) => update('statements.vatDeclared.declaredSales', value) })),
          h(Field, { label: '增值税申报进项税额' }, h(NumberInput, { value: st.vatDeclared.inputTax, onChange: (value) => update('statements.vatDeclared.inputTax', value) })),
          h(Field, { label: '未开票收入' }, h(NumberInput, { value: st.vatDeclared.unInvoicedSales, onChange: (value) => update('statements.vatDeclared.unInvoicedSales', value) })),
          h(Field, { label: '账面工资总额' }, h(NumberInput, { value: st.payrollDeclared.totalWage, onChange: (value) => update('statements.payrollDeclared.totalWage', value) })),
          h(Field, { label: '个税申报工资' }, h(NumberInput, { value: st.payrollDeclared.iitWage, onChange: (value) => update('statements.payrollDeclared.iitWage', value) })),
          h(Field, { label: '个税申报人数' }, h(NumberInput, { value: st.payrollDeclared.iitHeadcount, step: '1', onChange: (value) => update('statements.payrollDeclared.iitHeadcount', value) })),
          h(Field, { label: '社保缴纳人数' }, h(NumberInput, { value: st.payrollDeclared.socialHeadcount, step: '1', onChange: (value) => update('statements.payrollDeclared.socialHeadcount', value) })),
          h(Field, { label: '对公账户流入合计' }, h(NumberInput, { value: st.bank.totalInflow, onChange: (value) => update('statements.bank.totalInflow', value) })),
          h(Field, { label: '房产账面原值' }, h(NumberInput, { value: st.property.originalValue, onChange: (value) => update('statements.property.originalValue', value) })),
          h(Field, { label: '房产税计税原值' }, h(NumberInput, { value: st.property.taxOriginalValue, onChange: (value) => update('statements.property.taxOriginalValue', value) })))),
      findings.length > 0 ? h('div', { className: 'tx-kpis' },
        h(Kpi, { label: '勾稽组数', value: String(summary.total) }),
        h(Kpi, { label: '高危', value: String(summary.high), tone: summary.high > 0 ? 'bad' : 'good' }),
        h(Kpi, { label: '关注', value: String(summary.warned), tone: summary.warned > 0 ? 'warn' : undefined }),
        h(Kpi, { label: '合计影响', value: fmt(summary.affectedAmount) })) : null,
      findings.length === 0 ? h('div', { className: 'tx-card' }, h('div', { className: 'tx-empty' }, t('reconEmpty'))) : null,
      findings.length > 0 ? h('div', { className: 'tx-card' }, h('header', null, h('h2', null, t('finding'))) 
        , findings.map((finding) => h('div', { key: finding.id, className: 'tx-finding', 'data-sev': finding.severity },
          h('h3', null,
            h('span', { className: 'tx-chip', 'data-tone': finding.severity === 'high' ? 'bad' : (finding.severity === 'warn' ? 'warn' : 'good') },
              finding.severity === 'high' ? t('sevHigh') : (finding.severity === 'warn' ? t('sevWarn') : t('sevOk'))),
            finding.title,
            h('span', { className: 'tx-note' }, finding.id)),
          h('div', { className: 'tx-eq' }, finding.equation),
          h('dl', null,
            h('dt', null, t('diffAmount')),
            h('dd', null, fmt(finding.diff)),
            h('dt', null, t('causes')),
            h('dd', null, finding.causes.join('；')),
            h('dt', null, t('needs')),
            h('dd', null, finding.needs.join('、')),
            h('dt', null, t('ifUnexplained')),
            h('dd', null, finding.ifUnexplained))))) : null)
  }

  /* ───── ⑤ 报告 ───── */
  function renderReportTab() {
    // 预览不藏在按钮后面：底稿与报告是这一页的主体内容，默认就展开。
    // 之前做成"点按钮才显示"，按钮状态和滚动位置一配合就变成点了没反应，
    // 与其猜状态，不如让它一直在。
    const previewCard = h('section', { className: 'tx-card' },
      h('header', null,
        h('h2', null, t('previewWorksheet')),
        h('div', { className: 'tx-actions' },
          h('button', { type: 'button', onClick: () => onCopy('worksheet') }, '复制这份底稿'))),
      h('pre', { className: 'tx-raw' }, renderWorksheet(result)))

    const reportCard = h('section', { className: 'tx-card' },
      h('header', null,
        h('h2', null, t('previewReport')),
        h('div', { className: 'tx-actions' },
          h('button', { type: 'button', onClick: () => onCopy('report') }, '复制这份报告'))),
      h('pre', { className: 'tx-raw' }, renderReport(result)))

    // 复核留痕：这期的核对了没有、结论是什么
    const reviewCard = h('section', { className: 'tx-card' },
      h('header', null, h('h2', null, '复核留痕')),
      review
        ? h('div', null,
          h('div', { className: 'tx-kpis' },
            h(Kpi, { label: '结论', value: review.verdict || '未定', tone: review.verdict === '通过' ? 'good' : (review.verdict === '需整改' ? 'bad' : 'warn') }),
            h(Kpi, { label: '复核人', value: review.reviewer || '未填' }),
            h(Kpi, { label: '时间', value: (review.at || '').slice(0, 10) })),
          h('p', { className: 'tx-note', style: { marginBottom: 6 } }, review.note || ''),
          h('p', { className: 'tx-hint' }, '完成标志必须是能拿出来的东西：核了哪几项、结论哪档、谁核的。留在这里，客户来问时能对得上。'))
        : h('div', null,
          h('p', { className: 'tx-hint', style: { marginBottom: 8 } }, '这期还没留复核记录。核完填一句：核了哪几项、结论、谁核的。'),
          h(ReviewForm, { onSave: onSaveReview, defaultReviewer: profile.meta.preparer })))

    return h('div', null,
      h('section', { className: 'tx-card' },
        h('header', null, h('h2', null, t('tabReport'))),
        h('div', { className: 'tx-actions' },
          h('button', { type: 'button', onClick: () => onCopy('brief'), className: 'tx-primary' }, t('copyBrief')),
          h('button', { type: 'button', onClick: () => onCopy('worksheet') }, t('copyWorksheet')),
          h('button', { type: 'button', onClick: () => onCopy('report') }, t('copyReport')),
          h('button', { type: 'button', onClick: onExportXlsx }, t('exportXlsx')),
          h('button', { type: 'button', onClick: onExportCsv }, t('exportCsv'))),
        h('p', { className: 'tx-hint' }, '复制出去的简报可以直接发给客户或留给复核人；里面只有测算事实与待核提示，不含给模型的操作指令。')),

      reviewCard,

      h('section', { className: 'tx-card' },
        h('header', null, h('h2', null, t('scoreTitle')), h('span', { className: 'tx-chip', 'data-tone': result.score.high > 0 ? 'bad' : (result.score.warn > 0 ? 'warn' : 'good') }, result.score.level)),
        h('div', { className: 'tx-kpis' },
          h(Kpi, { label: '已判定项', value: String(result.score.evaluated) }),
          h(Kpi, { label: t('scoreOk'), value: String(result.score.ok) }),
          h(Kpi, { label: t('scoreWarn'), value: String(result.score.warn), tone: result.score.warn > 0 ? 'warn' : undefined }),
          h(Kpi, { label: t('scoreHigh'), value: String(result.score.high), tone: result.score.high > 0 ? 'bad' : undefined }),
          h(Kpi, { label: '未判定', value: String(result.score.skipped) })),
        h('p', { className: 'tx-hint' }, '只要有红灯项，分数即作废，直接按高风险处理。分数可以补，红线补不了。'),
        // 这张表很长；限定高度让它自己滚，免得把底稿和报告挤到看不见的地方
        h('div', { className: 'tx-scroll', style: { maxHeight: 420, overflowY: 'auto', marginTop: 8 } },
          h('table', { className: 'tx-table' },
            h('thead', null, h('tr', null, h('th', null, '编号'), h('th', null, '维度'), h('th', null, '检查项'), h('th', null, '状态'), h('th', null, '说明'))),
            h('tbody', null, result.checklist.map((row) => h('tr', { key: row.id },
              h('td', null, row.id),
              h('td', null, row.dimension),
              h('td', null, row.item),
              h('td', null, h('span', {
                className: 'tx-chip',
                'data-tone': row.status === 'high' ? 'bad' : (row.status === 'warn' ? 'warn' : (row.status === 'ok' ? 'good' : undefined)),
              }, row.status === 'high' ? t('scoreHigh') : (row.status === 'warn' ? t('scoreWarn') : (row.status === 'ok' ? t('scoreOk') : t('scoreSkip')))),
              h('td', { className: 'tx-note' }, row.note || ''))))))),

      previewCard,
      reportCard,

      h('section', { className: 'tx-card' },
        h('header', null, h('h2', null, '清空')),
        h('div', { className: 'tx-actions' },
          h('button', { type: 'button', className: 'tx-danger', onClick: onClear }, t('clear'))),
        h('p', { className: 'tx-hint' }, '数据只存在本机浏览器 localStorage，不上传任何第三方。清空后不可恢复。'))))
  }

  /** ⑥ AI 复核：把问题 + 本期简报填进新会话草稿，用户自己发送。 */
  function renderAi() {
    return h('div', null,
      h('section', { className: 'tx-card' },
        h('header', null, h('h2', null, 'AI 复核')),
        h('p', { className: 'tx-hint', style: { marginBottom: 10 } },
          '把本期测算交给 AI 复核。这里只把问题和数据填进一个新会话的草稿，不会自动发送——你在对话里确认后再按发送，积分由你掌控。'),
        h('label', { className: 'tx-field', style: { marginBottom: 10 } },
          h('span', null, '你想问什么'),
          h('textarea', {
            value: aiPrompt,
            placeholder: '例如：帮我核一遍房产税的减半和按季分摊对不对，还有没有漏掉的税种？',
            style: { minHeight: 120 },
            onChange: (event) => setAiPrompt(event.target.value),
          })),
        h('div', { className: 'tx-actions' },
          h('button', { type: 'button', className: 'tx-primary', onClick: onSendToAi }, '发给 AI 复核（新会话）'),
          h('button', {
            type: 'button',
            onClick: () => {
              const text = `${aiPrompt || '请复核本期测算'}\n\n${renderBrief(result)}`
              copyText(text).then((ok) => flash(ok ? '已复制，粘进对话发送' : '复制失败'))
            },
          }, '复制问题与数据')),
        h('p', { className: 'tx-hint', style: { marginTop: 10 } },
          uiWorkspace
            ? '会话服务可用：点第一个按钮会新开会话并预填，你按发送即可。'
            : '当前没有会话服务，只能用「复制问题与数据」手动粘进对话。')),

      h('section', { className: 'tx-card' },
        h('header', null, h('h2', null, '本期将一起发给 AI 的数据')),
        h('pre', { className: 'tx-raw', style: { maxHeight: 360 } }, renderBrief(result)),
        h('p', { className: 'tx-hint' }, '上面是即将随问题一起填入草稿的测算简报。发送前可以在对话里删掉不想给模型的部分。')))
  }
}

/* ────────────────────────── 复核表单 ────────────────────────── */

function ReviewForm(props) {
  const [verdict, setVerdict] = useState('通过')
  const [reviewer, setReviewer] = useState(props.defaultReviewer || '')
  const [note, setNote] = useState('')

  return h('div', null,
    h('div', { className: 'tx-grid', style: { marginBottom: 8 } },
      h(Field, { label: '结论' }, h(Select, {
        value: verdict,
        onChange: setVerdict,
        options: [
          { value: '通过', label: '通过' },
          { value: '有条件通过', label: '有条件通过' },
          { value: '需整改', label: '需整改' },
          { value: '退回', label: '退回' },
        ],
      })),
      h(Field, { label: '复核人' }, h('input', {
        type: 'text',
        value: reviewer,
        placeholder: '谁核的',
        onChange: (event) => setReviewer(event.target.value),
      }))),
    h('label', { className: 'tx-field', style: { marginBottom: 8 } },
      h('span', null, '核了哪几项（留下可追溯的记录）'),
      h('textarea', {
        value: note,
        placeholder: '例如：核了销项与进项勾稽、小微三项指标、个税累计预扣，结论通过。',
        onChange: (event) => setNote(event.target.value),
      })),
    h('button', {
      type: 'button',
      className: 'tx-primary',
      onClick: () => props.onSave({ verdict, reviewer, note }),
    }, '记录复核'))
}

/* ────────────────────────── 插槽注册 ────────────────────────── */

const inject = ['slots']

function apply(ctx) {
  // uiWorkspace 是 DSH core client 服务：startSession 把 prompt 预填到新会话草稿，
  // 由用户自己按发送——不擅自调用模型、不扣积分。取不到时面板的 AI 页会降级为"复制文本"。
  hostUiWorkspace = ctx.uiWorkspace
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PLUGIN_ID }, Workbench))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PLUGIN_ID,
    order: 58,
    label: () => t('panel'),
  }, Icon))
}

function Icon(props) {
  const size = (props && props.size) || 20
  return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': 'true' },
    // 天平：一条横梁、一个支点、两个托盘
    h('path', {
      d: 'M12 4v13M8 20h8M5 9h14M5 9l-2.5 4.5a3 3 0 0 0 5 0L5 9zM19 9l-2.5 4.5a3 3 0 0 0 5 0L19 9z',
      stroke: 'currentColor',
      strokeWidth: 1.7,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    }))
}

export { apply, inject, PLUGIN_ID }
