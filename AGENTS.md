# 笺间开发约定

## 开始修改前

- 先读用户本次目标和 `git status --short`。保留已有改动，按任务范围验证差异。原文件保持原编码和换行，中文显示异常先用 UTF-8 读取确认。
- 工程维护沿用现有界面、快捷键、焦点顺序、文件格式、存储键、数据目录和 IPC 契约。产品行为、数据迁移和发布需要相应的明确任务。
- 架构边界见 [docs/architecture.md](docs/architecture.md)，回归样本与测量方法见 [docs/baseline](docs/baseline/README.md)。

## 修改入口

- `apps/writer/frontend/src/App.jsx` 装配界面。文档持久化在 `document-workspace/`，跨界面操作在 `controllers/`，编辑器扩展在 `editor/`。检查浏览器预览桥与桌面桥的差异。
- `apps/writer/electron/main.cjs` 装配主进程。IPC 注册、参数校验和领域运行时保持分层。保存时保留路径授权、写入前版本复核和原子替换。日志与错误消息避免携带令牌和正文。
- 修改 `preload-src/` 后运行 `npm.cmd --prefix apps/writer/electron run preload:build`。修改帮助时按[知识库说明](apps/writer/knowledge/README.md)编辑源文件并生成索引。生成物随源文件一起核对。
- 全局 CSS 按 `styles.css` 的导入顺序加载。调整样式后对照现有参考图，先查明差异原因再考虑更新基线。

## 验证

在仓库根目录使用 PowerShell 和 Node 24。两个包各有锁文件。首次安装可分别运行 `npm.cmd --prefix apps/writer/frontend ci` 和 `npm.cmd --prefix apps/writer/electron ci`。交互测试需要 Chromium，可用前端的 `test:e2e:install` 安装。

- 缺陷修复优先补能复现的行为测试。按改动范围运行前端 `lint`、`test` 和 Electron `check`、`test`。
- 完整构建与交互回归用 `npm.cmd --prefix apps/writer/electron run release:prepare`。在此基础上单独运行 `npm.cmd --prefix apps/writer/frontend run test:visual`。两者顺序执行。
- 使用临时工作区、合成文档和独立用户目录复现读写问题。测试结果放入 `output/`，不要用真实文档、个人配置或在线模型做自动回归。
