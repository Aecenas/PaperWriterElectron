# 渐进式模块化架构

本文面向维护者，说明当前模块边界和重构时必须保持的契约。此次拆分的目标是降低架构热点的维护成本，不改变产品行为，也不要求为了行数重写职责已经清晰的模块。

## 不变的公共契约

任何模块迁移都必须保持以下外部行为：

- UI、DOM 层级、ARIA 语义、文案、快捷键、焦点和事件时序不变。
- `.letterpaper` 文件格式、document schema、存储键、缓存目录和历史兼容标识不变。
- IPC channel、参数顺序与形状、返回结构和事件名称不变。
- `window.paperWriter` 继续是扁平 API；现有 preload 方法名不能因内部领域拆分而改变。

需要调整这些契约时，应将其作为独立产品或数据迁移处理，不能夹带在模块化重构中。

## 早期模块化快照

下表保留首轮拆分时的历史行数。后续迭代的测试数据见[工程基线](baseline/README.md)及各阶段记录。

| 组合根 | 拆分前 | 拆分后 |
| --- | ---: | ---: |
| `frontend/src/App.jsx` | 19,771 行 | 5,848 行 |
| `frontend/src/styles.css` | 13,485 行 | 11 行入口、11 个有序片段 |
| `electron/main.cjs` | 4,425 行 | 1,500 行 |
| `frontend/src/bridge.js` | 2,036 行 | 15 行 |

文件超过约 1,000 行仍然只是重新审查职责的信号。比如文档持久化控制器集中维护保存、恢复、冲突和关闭的一组高风险不变量，因此不应仅为降低行数再把这组事务拆散。

## 前端边界

`apps/writer/frontend/src/App.jsx` 是顶层组合根。当前可复用领域通过以下公共入口暴露：

- `ai/index.js`：AI 运行态、上下文、结果和工具栏。
- `ai-settings/index.js`：AI 配置界面及其模型。
- `editor/index.js`：TipTap 扩展、编辑命令、画布、工具栏和批注。
- `templates/index.js`：模板模型、存储和模板界面。
- `export/index.js`：导出对话框。

资料阅读器暂由 `SecondaryResearchPane.jsx` 作为外观入口，具体阅读器位于 `research/`。浏览器兼容实现位于 `browser-bridge/`，不依赖 React 组件。

`controllers/index.js` 汇总 AI 配置与请求、模板、导出、资料、知识引用、对话框、状态、更新等应用级 controller/hooks。文件工作区由 `controllers/workspace-file-controller.js` 统一管理文件夹导航、打开/导入、树操作、搜索、watch 和外部版本校验。

文档工作区的高风险状态位于 `document-workspace/`：

- `workspace-state.js`：文档、tab、分组和会话的 React state、同步 ref 与窄写入 port。
- `document-runtime-kernel.js`：每个 tab 的 dirty/revision、恢复 revision、保存队列和运行态释放。
- `editor-runtime.js`：编辑器序列化、工作区快照和右分屏 hydration。
- `workspace-groups-controller.js`：主/次分组、文档与资料视图的选择、移动、关闭和对账。
- `document-session-controller.js`：会话持久化、恢复、恢复缓存与文件夹恢复编排。
- `document-persistence-controller.js`：手动保存、Save As、冲突处理、单 tab/窗口关闭、恢复自动保存、工作区后台落盘和删除屏障。

文档持久化 controller 的运行时门闩由稳定的共享 runtime state 保存，不能因 React 重新组合 controller 而重置。close、恢复自动保存、后台落盘和 blur 订阅只挂载一次，再动态委派给最新 controller；这可避免模式或右分屏变化反复重启 30 秒定时器。

依赖方向应保持为：

```text
App / 顶层页面
  -> 领域 index 或领域外观
    -> 同领域组件与模型
      -> 无 UI 的共享叶子模块
        -> bridge
```

领域内部文件不应反向导入 `App.jsx`，调用方也不应绕过 `index.js` 依赖另一个领域的内部文件。确需跨领域复用的纯函数，应先下沉到职责明确的共享叶子模块，且保持依赖图无循环。

### 双编辑器与交互边界

`App.jsx` 负责装配、顶层布局、弹窗挂载和跨领域协调。两侧的编辑器实例由 `document-workspace/use-document-editors.js` 连接到同一个 `editor-session.js` 会话。每侧独立记录正文归属、加载次序和选区。会话只依赖工作区已有的文档、分组和版本接口。切换模板、AI 或沉浸模式时保留同一会话。

- 标签和文件位置以文档和分组存储为准。编辑器装载正文前，快照从目标文档取值，跳过原编辑器的 HTML、批注、滚动位置和 JSON 缓存。
- 输入事务只登记修改、版本和编辑来源。保存或捕获会话时再读取实时正文。手动保存与恢复草稿的版本各自结算，写入期间的后续编辑保留脏标记。
- 选文件和重命名书签等跨越等待的操作通过 `captureTarget()` 校验当前窗格、标签、可编辑状态和正文加载次序。依赖精确选区的表情、公式和图表还要验证文档版本。
- `controllers/workspace-shortcuts.js` 按顺序处理工作区命令和沉浸模式快捷键，已被弹窗或搜索消费的按键不再下传。布局快照由 `ai-layout-port.js` 持有。
- 编辑操作分别在 `controllers/editor-elements.js`、`editor-media.js`、`editor-links.js` 中处理。`controllers/document-overlays.js` 绑定历史窗口、菜单目标和返回焦点。依赖 JSX 的组合逻辑由应用直接导入，避免纯 Node 测试加载组件树。

## 浏览器桥

`bridge.js` 是 15 行的组合入口，由以下四个领域工厂组装浏览器回退实现：

- `createBrowserWindowApi`
- `createBrowserAiApi`
- `createBrowserDocumentWorkspaceApi`
- `createBrowserResearchApi`

`bridge` 在 Electron 中使用 `window.paperWriter`，在普通浏览器中使用 `browserBridge`。两种运行环境允许能力实现不同，但调用方看到的方法名和调用形状必须稳定。

`bridge-surface-contract.test.js` 固定浏览器桥的完整方法表面；新增、删除或重命名方法时必须同步评估 Electron preload 契约，不能只修改组合入口。

## Electron 与 IPC

`main.cjs` 是 Electron 组合根，负责启动、依赖装配、应用生命周期、窗口和退出清理。IPC 统一通过 `ipc-registrar.cjs` 创建的可信 registrar 注册。该 registrar 会：

- 只接受当前主窗口 `webContents`。
- 拒绝子 frame。
- 校验调用页面 URL 是可信应用页面。
- 拒绝重复 IPC channel。

各领域 handler 由以下 registrar 注册：

- `application-ipc.cjs`
- `diagnostics-ipc.cjs`
- `research-web-view-ipc.cjs`
- `ai-config-ipc.cjs`
- `ai-generation-ipc.cjs`
- `ai-collaboration-ipc.cjs`
- `help-assistant-ipc.cjs`
- `research-translation-ipc.cjs`
- `workspace-folder-ipc.cjs`
- `document-open-ipc.cjs`
- `research-library-ipc.cjs`
- `workspace-research-ipc.cjs`
- `document-save-ipc.cjs`
- `document-output-ipc.cjs`
- `resource-ipc.cjs`
- `autosave-ipc.cjs`

领域 registrar 接收显式依赖并注册自己的 channel，不应直接创建窗口级全局状态，也不能绕过可信 registrar 调用原生 `electron.ipcMain.handle`。`main.cjs` 可继续拥有需要跨领域共享的生命周期状态，并通过 getter、setter、队列或服务显式注入。

有状态能力分别由 AI、文档存储与资源、导出、文件系统、资料和工作区 runtime 持有。`main.cjs` 只组合这些 runtime、registrar、窗口生命周期和退出清理；保存队列、watcher generation、AI request registry 等私有状态不能重新搬回组合根。

### 主进程退出与文档转换

`application-shutdown.cjs` 串联退出清理。先停止组稿和离线词典，再关闭工作区、资料、AI 和协作任务，最后依次等待文档写入和资源暂存清理。多次触发 `before-quit` 共用一次清理。后台任务失败时记录服务名称并继续收尾。

- 工作区首次搜索共享初始化任务。退出时先取消搜索，关闭监听器，再等正在执行的索引任务结束。资料库切换时，在删除旧缓存前先等待已经开始的写入。
- `temporary-files.cjs` 统一独占复制和失败清理。临时文件创建冲突时保留已有文件。原子写入按创建、写入、同步、关闭、重命名依次完成。
- `document-interchange.cjs` 保留对外接口和文件读写编排。Markdown、DOCX、引用、HTML 与资源上限分别由 `interchange-*.cjs` 处理。`docx-blocks.cjs` 把已清理的正文解析为段落、列表、表格和行内内容，禁止在解析过程中读文件。
- `document-values.mjs` 是两端共用的纯数据模块，随 Electron 主程序打包，Vite 直接导入。保持同步且无宿主依赖。旧资料 ID 和 CSL 字段名沿用各端的输入规则，落盘校验和自定义样式的完整性校验仍由主进程负责。

### AI 运行时

AI精灵由 `help-assistant-runtime.cjs` 在主进程持有检索、提示构造、单请求注册表和独立原子 JSON 历史。每次有效提问都会进入任务模型；常驻产品概览和相关知识检索只作为 RAG 上下文，不参与决定是否调用模型。`apps/writer/knowledge/` 的两层版本化源同时生成帮助中心主题与 Electron 检索索引；构建检查会拒绝失效关联、引用、版本和陈旧生成物。renderer 通过专用 bridge/IPC 只提交会话标识、请求标识和问题，不能提交知识块、正文或其他文档上下文。

AI 协作由 `ai-collaboration-runtime.cjs` 持有工作区只读检索、来源快照校验和两阶段提交；renderer 只负责意图选择、结构化方案校验及逐项审阅。资料翻译则由 `research-translation-runtime.cjs` 完成任务模型选择、分批请求和结构化响应修复，renderer 负责从当前预览提取安全文本块、定位临时译文和维护仅本次运行有效的 LRU 缓存。两条链路均通过独立 IPC 注册，不复用可携带任意正文的通用消息入口。

## Preload 生成流程

可维护源码位于 `apps/writer/electron/preload-src/`：

- `facade.cjs` 组合各领域 API。
- `ai-api.cjs`、`document-api.cjs`、`workspace-api.cjs`、`research-api.cjs`、`window-update-api.cjs` 定义命令方法。
- `subscriptions.cjs` 统一事件订阅与取消订阅。

`preload.cjs` 是由 `build-preload.cjs` 生成的 sandbox-compatible 单文件包，不能手工编辑。修改 `preload-src/` 后，在 Electron 目录运行：

```powershell
npm.cmd run preload:build
```

`preload-contract.test.cjs` 固定 `window.paperWriter` 的完整方法表面，并检查每个 invoke 的 channel/参数、事件载荷/取消订阅以及生成包新鲜度。`npm.cmd run check` 也会拒绝过期的 `preload.cjs`。

## CSS 层叠

`main.jsx` 在应用组件后引入 `styles.css`。该文件只负责全局样式的导入，按以下顺序加载十一个片段。

1. `styles-foundation.css`
2. `styles-sidebar-templates.css`
3. `styles-workspace-dialogs.css`
4. `styles-data-safety.css`
5. `styles-editor-paper.css`
6. `styles-pagination.css`
7. `styles-professional-content.css`
8. `styles-ai.css`
9. `styles-ai-composition.css`
10. `styles-status-export-help.css`
11. `styles-output-responsive.css`

全局顺序由 `style-bundle-contract.test.js` 固定。组件还会单独引入样式，例如 `App.jsx` 引入 `workspace-features.css`，资料阅读器引入 `research-workspace.css`。这些文件中的普通选择器依然参与全局层叠。移动导入前要核对生产构建结果，尤其是异步面板、打印样式和窄窗口覆盖规则。

文件夹和资料搜索共用 `.workspace-search-palette`，基础规则位于 `workspace-features.css`，窄屏覆盖紧随其后。同一属性的连续声明有时提供兼容回退，例如视口高度的 `vh` 与 `dvh`，分页中的 `avoid` 与 `avoid-column`。

## 不可破坏的不变量

高风险逻辑不能在“机械拆分”中被分散或简化：

- 文档 tabs、编辑器同步、dirty/revision、保存队列、自动保存、恢复和外部冲突属于同一文档工作区一致性边界。
- 保存必须保留预期 revision 校验、生成归档后的再次校验、提交前校验、原子替换和提交结果验证；冲突副本不能复用错误的文档身份。
- 工作区及资料写操作必须继续经过既有 mutation queue，避免并发写入覆盖。
- watcher 必须保留 generation/身份隔离，旧 watcher 或旧异步结果不能污染新工作区。
- AI 取消必须保留 request identity 与结算竞态保护；取消后不能继续发送旧 delta，也不能提前删除一个仍在结算的请求。
- 关闭流程必须保留 renderer 确认、`close-ready`/`close-canceled` 和不可用 renderer 的退出兜底。
- 文件访问能力、路径校验、schema 兼容检查、缓存及历史恢复语义不能因文件移动而放宽。

## 验证命令

以下命令从仓库根目录运行，使用 Windows PowerShell 和 Node 24。首次恢复依赖时在两个包目录分别执行 `npm.cmd ci`，再运行前端的 `test:e2e:install` 安装 Chromium。

```powershell
npm.cmd --prefix apps/writer/frontend run lint
npm.cmd --prefix apps/writer/frontend test
npm.cmd --prefix apps/writer/electron run check
npm.cmd --prefix apps/writer/electron test
npm.cmd --prefix apps/writer/frontend run build
npm.cmd --prefix apps/writer/frontend run check:bundle
npm.cmd --prefix apps/writer/frontend run test:e2e:only
npm.cmd --prefix apps/writer/frontend run test:visual
npm.cmd --prefix apps/writer/frontend run test:electron-smoke
```

`lint` 使用前端安装的 ESLint，覆盖前端、Electron、知识库脚本和仓库脚本。CI 单独运行此项。Electron 的 `check` 递归检查 CJS 语法，并验证 preload 和知识库生成物。浏览器交互和视觉测试都使用当前构建，按顺序运行以免争用预览端口。

正式打包先执行 `release:prepare`，覆盖两端 Node 测试、生成物、生产构建、体积预算、交互测试和真实 Electron 冒烟。静态检查、视觉对照与打包后冒烟需单独执行。生成 `apps/release/win-unpacked` 后，运行 `npm.cmd --prefix apps/writer/electron run test:packaged-smoke` 验证 ASAR 页面和打包后的 preload。

启动器静态检查和 prerequisites smoke：

```powershell
Set-Location <仓库根目录>
.\scripts\Test-Launch-PaperWriter.ps1
.\scripts\Test-Launch-PaperWriter.ps1 -Smoke
```

涉及布局、层叠、焦点或交互的改动，还应在固定窗口尺寸下对照重构前后截图，并覆盖打开/编辑/保存、自动保存恢复、外部冲突、双编辑组、导入导出、资料阅读、AI 启停与应用、关闭更新等关键流程。

[测试与故障回归](baseline/phase-6.md)列出了真实进程、旧版文档、复杂导出和基准测试的复现方式。[代码质量与维护](baseline/phase-7.md)说明静态检查规则。[最终验收](baseline/phase-8.md)汇总打包、兼容性与性能验证。测试数量、产物哈希与耗时随版本变化，以对应阶段实测为准。

## 新增领域的规则

1. 先定义职责边界和公共入口，再移动代码；不要以“低于某个行数”为拆分目标。
2. 新前端领域优先提供 `index.js`，调用方只依赖其公共导出；领域内部保持单向依赖。
3. 新 IPC 领域提供 `*-ipc.cjs` registrar，通过 `main.cjs` 显式注入依赖，并由可信 registrar 注册。
4. 新 preload 能力先加入对应 `preload-src/*-api.cjs`，再生成 `preload.cjs`，同步核对桌面桥和浏览器预览桥的契约测试。
5. 全局样式放入现有片段，组件样式限定在对应容器内。检查动态类名和第三方生成的标记后再删除选择器。
6. 测试优先验证模块行为、IPC/bridge 契约和安全不变量。不要把测试固定在 `App.jsx`、`main.cjs` 或旧 monolith 中的源码位置；只有明确的静态安全规则才应检查源码形态。
7. 每次迁移保持可回滚，并在继续下一个领域前跑完与风险相称的测试、构建和视觉验证。
