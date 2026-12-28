# 笺间工程基线 · 第一阶段

2026-12-26，Windows x64。后续修复以当前工作区为对照，已发布版本 `v1.2.3`（`5a30cec`）只用于区分问题的来源。第一阶段未修改产品行为。

**首先复查关闭窗口时误报未保存的问题。** 在全新用户配置下直接打开已有信笺，不修改文章，关闭窗口时出现“当前信笺尚未保存”。当前工作区和单独从标签构建的 v1.2.3 各复现 2/2 次。两组的活动信笺均为已保存，后台同时存在被标为未保存的“未命名信笺”。未发现本实验的原文发生变化。

## 验证范围

| 项目 | 结果 |
| --- | --- |
| 前端、Electron 测试 | 690/690、606/606 通过。后者含单独进程的 6 项 |
| 生成文件及语法 | 帮助知识库、preload 与 179 个 CJS 文件通过 |
| 浏览器交互 | 36/36 通过，Playwright 使用 1 个 worker 在 Chromium 中执行 |
| 桌面验证 | 真实 Electron 的外部打开、会话恢复、未保存编辑保留、文件访问范围、窗口尺寸和关闭握手通过 |
| 启动器与发布准备 | 在隔离副本按锁文件重新安装后，启动器 `-Smoke` 和 `release:prepare` 通过 |
| 前端构建预算 | 总计 120.64/125 MiB，JS 10.95/12 MiB，最大 JS 1.44/1.50 MiB，CSS 0.52/0.60 MiB，字体 21.17/22 MiB，图片 88.00/92 MiB |

首次按现有依赖完成检查后，在独立副本对两端执行 `npm ci` 并重跑发布前检查，测试数量、构建体积和静态分析结果一致。Node 24.15.0、npm 11.11.0、Vite 7.3.8、Electron 41.10.7、Playwright 1.62.0、electron-builder 26.15.3。两端清单与锁文件均为 1.2.3，Windows CI 和发布工作流使用 Node 24。真实目录与干净安装目录均通过 `npm ls --all`。

本地旧产物 `apps/release/latest.yml` 标记 1.2.1，本次只采用重新构建的当前源码。未打包、签名、发布或调用在线模型。浏览器交互测试使用离线数据，桌面性能来自未打包的 Electron 加载生产前端。安装包验证留到最终验收。

## 关闭提示的复查路径

1. 使用独立的空白用户目录，以 `article.letterpaper` 作为启动参数。等待标题、正文和可编辑状态就绪。
2. 检查两个标签的状态。只有后台未命名标签出现未保存标记，当前文章状态栏显示“已写入工作区”。
3. 不编辑正文，发出原生关窗请求，记录对话框后选择“取消”。常规 Electron 冒烟测试显式回应关闭握手，无法覆盖此处提示的准确性。
4. 检查 [初始状态](../../apps/writer/frontend/src/document-workspace/workspace-state.js#L80)、[替换空白标签的判定](../../apps/writer/frontend/src/document-workspace/workspace-groups-controller.js#L592)、[关窗时收集改动](../../apps/writer/frontend/src/document-workspace/document-persistence-controller.js#L768) 和 [弹窗标题](../../apps/writer/frontend/src/App.jsx#L2798)。已确认单个未保存标签会统一显示“当前信笺尚未保存”，空白标签何时变为未保存仍需跟踪。
5. 修复时同时覆盖未触碰的空白页、已输入内容的未命名稿、真实恢复稿和后台有改动的已命名文件。保留真实修改的关闭保护。

## 文档和性能

共 12 份合成样本，均通过归档 CRC 检查和 Electron `openDocumentPath` 读取。旧版无身份样本在内存中获得身份，未来版以只读方式打开并保留额外字段。未对原样本进行迁移写回。

| 样本 | 复查用途 |
| --- | --- |
| article | 两节中文正文、引用、大纲、首次打开、窗口关闭 |
| short / medium / long / dense / book | 等长段落的纯中文正文，用于输入、保存和工作集对照 |
| mixed | 目录、嵌套列表与表格、代码换行、分页符、公式、Mermaid、图片 |
| images50 / images100 | 50 或 100 个独立图片节点，共用 2×2 像素测试图。适合检查节点行为，不能代替大图解码压测 |
| legacy / missingId / future | v1 无身份 .paperdoc、v2 无身份 .letterpaper、模拟未来格式 v999 |

短篇 article 的三次进程启动至正文可编辑耗时为 1,402.9、1,366.3、1,404.6 ms，中位数 **1,402.9 ms**。每次均为新进程和新配置，保留操作系统文件缓存。

| 字符数 / 段数 | 启动 ms | 工作集 MiB | 输入中位数 ms | 输入 P95 ms | 保存中位数 ms | 最慢保存 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 5,000 / 50 | 1,388.0 | 588.8 | 4.95 | 5.8 | 54.3 | 56.9 |
| 50,000 / 500 | 1,457.5 | 609.4 | 11.20 | 12.7 | 55.5 | 62.3 |
| 100,000 / 1,000 | 1,421.4 | 635.1 | 17.55 | 18.7 | 64.7 | 78.1 |
| 100,000 / 4,000 | 1,591.9 | 704.5 | 33.25 | 36.7 | 79.9 | 207.7 |
| 300,000 / 3,000 | 1,635.1 | 701.5 | 44.80 | 48.5 | 113.4 | 166.9 |

- 启动从调用 Playwright 启动 Electron 到活动编辑器可编辑、标题及正文匹配，包含自动化开销。每种长文启动一次。随后固定视口为 1440 × 900，等待 1 秒，合计 Electron 各进程的工作集。共享内存可能重复计入。
- 输入从 `beforeinput` 到首次动画帧回调，文末每次插入一个汉字，间隔约 80 ms。去掉两次预热，保留 24 次，P95 取排序后第 23 个数。此指标没有覆盖中文输入法组字和最终屏幕绘制。
- 保存从发送 Ctrl+S 至状态栏变为已保存，每份 5 次。每次随后重新解包，核对 CRC、标题、完整正文和段落数。25 次均通过。实际读回核对的时间未计入保存耗时。
- 10 万字从 1,000 段变为 4,000 段，输入中位数增加 15.70 ms。后续可分别测量 [派生统计](../../apps/writer/frontend/src/editor/decorations.js#L463)、节点更新与页面布局，先定位再优化。数值作为同机参考，尚未设为构建门槛。

## 依赖与复杂度

下图显示主要装配和运行时调用关系。完整的逐文件静态依赖表可由 [inspect.cjs](../../scripts/baseline/inspect.cjs) 重建。

```mermaid
flowchart TD
  A[main.jsx] --> B[App.jsx]
  B --> E[TipTap 和编辑器视图]
  B --> G[标签与编辑组]
  B --> C[AI、资料、导出等控制器]
  B --> S[会话恢复]
  B --> P[文档持久化]
  E -->|编辑变更| R[标签版本、修改状态和保存队列]
  G --> R
  S --> R
  P --> R
  C --> H[bridge.js]
  P -->|注入的文档接口| H
  S -->|注入的文档接口| H
  H -->|浏览器预览| F[browser-bridge]
  H -->|桌面| L[preload / window.paperWriter]
  L -->|IPC| I[领域 IPC 处理器]
  M[main.cjs] -->|注册| I
  M -->|组装| T[存储、历史、资料、AI 等运行时]
  I --> T
  T --> D[工作区文件、恢复缓存和历史]
```

| 范围 | 手写文件 | 行数 | 至少 1,000 行 | 静态 JS 模块 / 依赖边 | 分支评分 ≥ 20 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 前端 src | 277 | 91,773 | 15 | 251 / 590 | 79 |
| Electron 根目录及 preload-src | 94 | 31,758 | 5 | 94 / 119 | 48 |

手写统计排除测试和生成文件，前端含 27 个 CSS 文件。静态图包含一份生成的帮助主题 JS，排除生成的 preload 包。以 Babel 解析本地静态导入、重导出及字面量动态导入和 require，共 345 个模块、709 条去重边，未发现环或解析失败的本地代码引用。运行时注入、IPC 和计算出的模块路径需要单独审查。

扫描到 8,863 个函数。每个函数从 1 起计，分支、循环、非默认 case、catch、三元表达式和逻辑表达式各加 1，嵌套函数另计。14 个函数达到 40。JSX 条件渲染也会增加计数，评分只用于确定阅读顺序。

| 优先阅读位置 | 观察 |
| --- | --- |
| [App.jsx](../../apps/writer/frontend/src/App.jsx#L297) | 5,881 行，56 个直接本地依赖，App 函数评分 196。优先按编辑会话和布局状态归属梳理 |
| [document-persistence-controller.js](../../apps/writer/frontend/src/document-workspace/document-persistence-controller.js#L258) | 1,236 行，persistCapturedSave 评分 55。保留保存、冲突和恢复之间的时序约束 |
| [document-interchange.cjs](../../apps/writer/electron/document-interchange.cjs#L1826) | 2,716 行，structuredBlocks 评分 55。先固定嵌套结构与导出结果 |
| [main.cjs](../../apps/writer/electron/main.cjs) | 1,512 行，53 个直接本地依赖。区分正常装配和业务逻辑 |
| [桥接入口](../../apps/writer/frontend/src/bridge.js) | 36 个模块直接引用。优先保持浏览器与 Electron 的参数和返回值契约 |

对至少 80 个词法单元的完整函数体，忽略空白和注释，保留标识符和字面量，发现五组相同实现。搜索面板两处键盘处理、模板控件两处副作用、会话读取与写入的标签转换、编辑器与模板的颜色规范化、右栏与编辑组的路径规范化。优先核对后两组的语义。是否合并取决于职责和变化方向。

## 18 个未提交文件的审查结论

| 变更范围 | 已有验证及后续检查 |
| --- | --- |
| 保存控制器、会话控制器、历史操作及各自测试，另含 App.jsx，共 7 个文件 | 已覆盖保存排队、重载作废旧请求、后台写入互斥、恢复路径去重、非活动标签关闭。删除完成后重新读取快照。后续核查确认期间新变脏的标签以及删除过程中继续输入的情况 |
| 旧档身份处理及两份测试，共 3 个文件 | 使用归档原字段区分已有身份与读取时生成的身份。已覆盖首次持久化和再次调用。后续核查真实旧档迁移备份及重开 |
| DOCX 转换与测试、分页图片 IPC 与测试、导出弹窗，共 5 个文件 | 已覆盖多层列表、起始编号、连续导出的目录隔离。沿用工作区原有的独立子目录行为。后续模拟写到中途失败及核对弹窗路径 |
| AI 协作运行时和测试，共 2 个文件 | 已覆盖目标抢占、硬链接及中断日志恢复。后续检查文件系统不支持硬链接时的退出和清理 |
| .gitignore | 原有改动已忽略 output 与 .playwright-cli。原始产物留在本机 |

## 重现与交接

以下命令在独立 Windows 项目副本根目录执行，以免替换日常开发目录中的依赖。副本应包含本次新增的 scripts/baseline 目录。发布准备会重建 dist 和 preload，并运行原有测试、体积检查与 Electron 冒烟测试。端到端测试需要项目锁定的 Chromium，预览使用 4174 端口。

```powershell
npm.cmd --prefix apps/writer/frontend ci --no-audit --no-fund
npm.cmd --prefix apps/writer/electron ci --no-audit --no-fund
npm.cmd --prefix apps/writer/frontend run test:e2e:install
$env:CI = 'true'
npm.cmd --prefix apps/writer/electron run release:prepare
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\Test-Launch-PaperWriter.ps1 -Smoke
node scripts/baseline/inspect.cjs | Set-Content -Encoding utf8 .\output\structure.json
node scripts/baseline/desktop.cjs
```

单独传入 `--samples-only` 只生成文档和清单，`--startup-only` 只跑两次未编辑关窗检查。桌面脚本每次建立独立的 `output/baseline/desktop-*` 目录，输出原始数据与截图。只编辑临时副本，隔离配置目录在测试结束后清理。先观察标签状态，再判断是否需要关闭确认。关闭提示为观察记录，修复后以不再出现误报为目标。

[测量记录](measurements.json) 保存工作区改动指纹、样本与截图指纹和逐次测量数据。sourceSHA256 将 apps/writer 下 794 个受控文件按相对路径排序，每行拼接文件字节的 SHA-256 小写十六进制、两个空格、仓库相对路径和 LF，再对整体 UTF-8 字节计算 SHA-256。不同换行方式会影响指纹。

本机原始资料位于 `output/baseline/phase-1-0JLa1B/`。其中 `source.json` 记录初始文件，`structure.json` 保存静态图，`checks/clean-release-prepare.log` 是干净构建日志，`desktop/` 含样本、逐次测量和六张截图，`v123-startup.json`、`v123-close.png` 是标签对照。比较时保留原件，将新结果输出到独立目录。界面截图使用 1440 × 900 和 800 × 720 两种 CSS 视口。

后续先处理关窗误报和真实草稿保护，再进入保存与恢复的并发验证。文档中关于 F11 隐藏工具栏的旧描述与实际行为有差异，留到维护文档阶段修订。
