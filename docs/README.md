# 笺间文档

这里存放笺间的功能说明、使用说明和发布维护文档。

## 文档目录

- [功能总览](features.md)：面向使用者说明各项核心功能。
- [AI 功能说明](ai.md)：说明 AI 设置、AI 优化、AI 协作、审阅提交和记录保存方式。
- [渐进式模块化架构](architecture.md)：说明维护边界、公共契约、不可破坏的不变量和验证方式。
- [发布与维护](release.md)：说明版本号、构建、检查、打包和 GitHub Release 准备流程。

## 维护入口

- [工程基线](baseline/README.md)记录对照环境、样本和复现步骤。[第六阶段](baseline/phase-6.md)说明测试分类和故障模拟，[第七阶段](baseline/phase-7.md)记录静态检查和依赖核对结果。完整修复清单与剩余问题见[最终验收](baseline/phase-8.md)。
- [项目开发约定](../AGENTS.md)列出修改边界和验证命令。
- [内置知识库](../apps/writer/knowledge/README.md)说明帮助主题和检索索引的更新流程。产品行为变化时，同步核对 README、相关专题与内置帮助。
