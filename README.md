# 税衡 · TaxScale（DSH 版 v2.1.0）

财税师工作台。录一遍业务数据，得到一张带依据、带算式、能复核的税额表；跑一遍三表勾稽，把"哪里长得不对"摆到桌面上；出底稿和报告，导成 xlsx 交出去。

三个 Agent Skill（查错 / 算税填表 / 审单据）保留原样，v2.0.0 在它们之上加了一个面板和六个工具。

## 包含什么

```
dsh-taxscale/
├── index.js                 # Host：注册 3 个技能 + 6 个工具
├── cordis.patch.yml         # 组合包 patch
├── package.json             # dsh.bundle.patch + dsh.client(web)
├── plugin.json              # Agent Plugins 1.0 清单（Bridge 读它识别包）
├── engine/                  # 算税引擎（面板与工具共用）
├── client/                  # 面板（index.js 是生成产物）
├── scripts/build-client.mjs # 把 engine/ + client/ 打成浏览器模块
├── skills/
│   ├── tax-diagnosis/       # SKILL.md + references/ + templates/（查）
│   ├── tax-filing/          # SKILL.md + references/ + templates/（算）
│   └── tax-review/          # SKILL.md + references/ + templates/（审）
├── locale/ docs/ assets/
└── test/                    # engine / xlsx / client 三组自检
```

## v2.0.0 加了什么

| 能力 | 位置 |
|---|---|
| 面板「税衡」：五页签，录数据实时算 | `client/` |
| 六个工具：算税、勾稽、底稿、报告、读表、导出 | `index.js` |
| 九税种算税引擎（含临界点与告警） | `engine/` |
| xlsx / csv 读写（零依赖） | `engine/zip.js`、`xlsx.js`、`xlsx-browser.js` |
| 测算底稿与检测报告（Markdown） | `engine/render.js` |

技能正文一个字没改。v1.4.0 那层技能注册逻辑也原样保留——原来能用，就没动它。

## 为什么面板和工具不会算出两个数

`engine/` 是唯一真相源。面板调用 `computeAll()`，工具也调用 `computeAll()`，底稿渲染读的是同一次计算的返回值。

面板里**不做任何税额计算**——一旦面板自己算一遍，它和底稿就会出现第二个真相源，然后开始互相打架。

## 安装

作为 DSH 组合包安装（推荐）：

```bash
dsh plugin --profile desktop add ./taxscale
```

或在插件市场搜「税衡」。

装完重启 DSH。若边栏出现「税衡」入口、插件面板列出六个 `tax_*` 工具与三个技能，即加载成功。

### 只装技能（不需要面板）

把 `skills/` 下的三个文件夹拷进 `~/.dsh/skills/`，每个目录里保留 `SKILL.md`。

## 开发

```sh
node scripts/build-client.mjs      # 改完 engine/ 或 client/ 必须重新打包
node --test test/*.test.mjs        # 全量自检（199 项）
```

`client/index.js` 是**生成产物**，不要直接改。改 `client/panel.js`、`client/strings.js`、`client/store.js` 或 `engine/*.js`，然后跑打包脚本。

打包脚本做的事：按依赖顺序把引擎与面板内联成一个作用域（`import`/`export` 变成同作用域函数），把 `node:zlib` 那个点换成 `DecompressionStream`，外面套上 DSH 客户端模块契约。不引打包器——这个插件不该有构建依赖。

## 兼容性

- 目标 DSH：0.2.1 — 0.2.x（package.json `engines.dsh` 声明）
- **dsh-go（Android 客户端）适配**：六个 `tax_*` 工具都声明了 `output.presentationMeta`，在 dsh-go 里会把测算结果画成原生工具卡（税额概览、勾稽差异、底稿/报告、导入导出）。工具卡无按钮、不占插槽，SSH/远控主机也能显示；桌面 DSH 与网页版读到的是通用卡，行为不变。
- 运行时零依赖：不引入任何第三方包，面板只 `require("react")`；工具卡自己手写 JSON 视图，不依赖 `@dsh-go/plugin-kit`
- 不联网、不引 CDN、不用外部图标
- 面板数据只存本机 localStorage

## v2.1.0 更新

相对 v2.0.0：修复房产税六税两费减半与按季分摊、印花税只认合同列明税额、跨期结转不再复制本期收入合同、勾稽假高危与影响额口径、简报移除给模型的指令、新建期间继承客户级信息；补齐六个工具的 `output` 契约（DSH 0.2.2+ 注册必填）并适配 dsh-go 原生工具卡。政策口径数据未改动。

## 口径与边界

- 政策口径截止 **2026-11-19**。申报表行次、减免性质代码每年可能微调，**以当期表样为准**。
- 中间计算全精度，只在输出时取到分——中途取整的误差会一路带进汇算。
- 每条结论挂文号；拿不准的标 ⚠️，不假装确定。
- 不出鉴证意见、不签字、不代持纳税人身份提交申报。
- 事实触及虚开（刑法 205 条）或逃税（201 条）时，停止税负优化讨论，转执业税务师与刑事律师。

## 数据与隐私

- 客户档案、期间录入、复核记录都只存在**本机浏览器 localStorage**，不上传任何第三方服务器。
- **「复制简报」会把客户的收入、工资、税负发进对话（即交给模型）**。发之前确认你已获得客户授权——工具不替你判断该不该发。
- 清空浏览器数据会同时清掉客户档案，无法找回。重要数据请用「导出工作簿」另存。

## 来源

v1.x 由 WorkBuddy 专家「税衡 / TaxScale」v1.3.0 迁移。v2.0.0 的引擎、面板与工具为新增，v2.1.0 修复可用性测试反馈并适配 dsh-go。
