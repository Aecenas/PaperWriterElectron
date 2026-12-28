# 笺间第六阶段 · 测试体系与故障回归

2026-12-28，Windows x64，Node 24.15.0，Electron 41.10.7，Playwright 1.62.0。对照为[第五阶段](phase-5.md)完成后的工作区。改动限于测试、测试配置与工程记录。生产代码、用户数据、依赖版本和文档格式保持不变。

## 测试分类

| 测试范围 | 文件 | 行为 | 契约 | 源码检查 | 合计 |
|---|---:|---:|---:|---:|---:|
| 前端 Node | 114 | 492 | 25 | 193 | 710 |
| Electron Node | 87 | 440 | 130 | 60 | 630 |
| 浏览器交互 | 15 | 48 | 0 | 0 | 48 |
| 视觉对照 | 1 | 2 | 0 | 0 | 2 |
| 合计 | 217 | 982 | 155 | 253 | 1,390 |

[清单脚本](../../scripts/testing/inventory.cjs)运行 Node 测试以获取实际展开的用例名、文件和位置，另从两个 Playwright 配置枚举交互与视觉用例。浏览器执行结果由单独命令验证。分类是便于筛选的启发式标记，每个用例只计一次。优先识别读取源码及样式的检查，再识别 IPC、协议和接口契约，其余归为行为测试。混合用例可能同时验证多种性质，计数不能衡量代码覆盖率。

此次移除了前端标签栏测试中的 5 项源码检查。对应的交互测试实际操作出入菜单、双页模式、后台标签字号、模板选择和版本历史，检查操作顺序、可用性、作用对象及焦点返回。保留样式规则、安全边界、IPC 通道和模块图等静态约束。真实 Electron、打包后应用、拼写和启动器冒烟属于独立行为脚本，构建预算、生成文件及语法检查单独计入工程验证。

## 故障矩阵

| 故障 | 注入与核对 |
|---|---|
| 写入中途失败 | 真实临时文件先写 32 字节，再抛出 ENOSPC。核对原文件逐字节相同、临时文件已清理、队列能重试 |
| 保存进程退出 | 独立 Node 子进程在真实原子重命名前或后直接退出。新存储会话检查主文件 CRC、正文、草稿身份和重新保存。该实验覆盖进程退出，不模拟整机掉电 |
| 外部修改 | 在两次版本校验间写入等长外部文档。实际 Electron 中通过 preload 保存过期版本，核验外部文件原字节及独立冲突副本 |
| AI 中断 | 通过离线桥接在协作方案接收阶段拒绝请求。核对输入保留、编辑恢复、没有进入提交阶段、文档 JSON 不变 |
| 导出异常 | 模拟目标写入失败，核对未保存正文、脏标记和保存调用，重新选择路径后可重试 |
| 损坏文档 | 打开截断的归档后继续打开有效文档。实际桌面窗口的标签数量和未保存正文保持不变 |
| 快速重复操作 | 两篇文档交错执行 24 次保存与会话自动保存，重开会话核对各自最后版本。保留同帧切换与保存测试 |
| 缺失资源 | 图片资源请求返回 404，正文仍可读。失败保存保留原件，随后有效文档可以打开和保存 |

主要用例见[存储生命周期](../../apps/writer/electron/document-lifecycle.test.cjs)、[真实 Electron 冒烟](../../apps/writer/frontend/scripts/electron-smoke.mjs)、[工作区交互](../../apps/writer/frontend/tests/e2e/workspace-behavior.spec.js)和[文档安全](../../apps/writer/frontend/tests/e2e/document-safety.spec.js)。文件测试只使用生成的样本、临时用户目录和本机资源，不请求在线模型。

## 对照与验收

- v1、v2、v3 分别经过读入、迁移备份判断、保存和新会话重开。核对标题、作者、Unicode 正文、文档身份和实际图片字节。未来版本保持只读，拒绝改写且源文件不变。
- [复杂导出测试](../../apps/writer/electron/complex-export.test.cjs)对照[固定样本结果](../../apps/writer/electron/test-support/export-expected.json)。比较 TXT、Markdown、HTML 正文与警告，以及 DOCX 转回的可见结构、分页、编号、图片字节、脚注、文献与可编辑公式。跳过 ZIP 时间戳一类非确定字段。当前 Markdown 会把起始编号 4 重新从 1 排列，并展平嵌套表格。记录现状以便后续评估，未改动转换器。
- [视觉回归](../../apps/writer/frontend/tests/visual/workspace.spec.js)覆盖工具栏、信纸上半部、800 × 720 窗口的导出对话框及滚动后的操作区。四张图连续三轮通过。首次试验发现按元素截取会跟随工具栏移动，已改用固定视口坐标。在隔离副本注入 20 像素平移后捕获 7,797 个差异像素。正常比较禁止自动补图，配置容差为 0.05% 像素。不同系统字体和 Chromium 版本可能影响渲染。
- [性能回归](../../scripts/testing/performance.cjs)用第五阶段的实测数据比较长文、图片、混排、切换、内存与桌面保存。42 项检查全部通过。用第五阶段优化前的数据做反向检查，19 项触发告警。输入和切换等中位数容差取基线加 4 毫秒与基线乘 1.75 中较大值。微基准、派发次数和内存另设上限。阈值用于发现明显退化，建议同机、低负载复测。本轮 30 万字桌面输入中位数 31.0 毫秒，60 轮开关文档后 JS 堆增加 3.64 MiB，监听器净增 0。
- 同一批 48 项交互测试关闭重试后，1 个工作进程耗时 75.9 秒，2 个耗时 45.8 秒。双进程连续 3 轮共 144 次全部通过，无重试、跳过或偶发失败。默认 2 个进程，同一测试文件仍顺序执行。Electron 的独立搜索工作进程测试保持隔离。
- 在按锁文件安装的独立副本执行 `release:prepare`。710 项前端测试、630 项 Electron 测试、48 项浏览器测试、真实 Electron 冒烟、193 个 CommonJS 文件检查、知识库、preload 和 120.25 MiB 的构建预算检查通过。视觉及性能验证独立运行。未生成安装包、签名或发布，未运行依赖已打包程序的冒烟。

## 重现

在按[基线说明](README.md#重现与交接)安装依赖的副本根目录运行。桌面及性能命令会启动隔离实例，浏览器测试使用本机 4174 端口。

```powershell
npm.cmd --prefix apps/writer/electron run release:prepare
node scripts/testing/inventory.cjs > test-inventory.json
npm.cmd --prefix apps/writer/frontend run test:visual
node scripts/testing/performance.cjs --desktop
```

单独排查交互测试时，使用 `npm.cmd --prefix apps/writer/frontend run test:e2e:only -- --workers=1 --retries=0`。重复测试用 `--workers=2 --repeat-each=3 --retries=0`。视觉检查出现差异时，先审阅 `output/playwright/visual` 的预期图、实际图和差异图，确认每项变化后才更新对应基准。

本机验证目录为 `output/pw-tests-q1F8N3/`。逐项清单见 `test-inventory.json`，交互计时见 `single6.json`、`browser-2.json` 和 `repeat6.json`。反向验证、性能、视觉和最终结果见 `controls.log`、`visual-control-fixed.log`、`bench6.log`、`visual-final.log` 和 `final6.log`。本阶段独立回退副本及文件摘要在 `rollback/` 下。
