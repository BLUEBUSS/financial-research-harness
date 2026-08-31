# 实施计划目录

v0.1 产品发现和架构设计已经确认。实施计划将依据已批准设计生成。

以下设计输入已经完成：

1. NVDA Research Project 目录与 manifest；
2. Fact、Evidence、Claim、Event、Relationship 和 Change 对象；
3. 文件与 SQLite 的存储边界；
4. 变化检测与可信度流程；
5. Codex Skill、MCP、app-server 和自建前端的职责；
6. MVP fixture、Evals 和验收标准；
7. 代码来源和许可证台账。

正式实施计划写入：

`docs/plans/YYYY-MM-DD-<topic>-implementation-plan.md`

当前计划：

- `2026-08-29-codex-native-nvda-mvp.md`：第一阶段 Codex 原生 NVDA MVP。完成 dogfood 门槛后，才为自建 React 金融前端单独设计和规划第二阶段。
- `2026-08-30-b-first-bounded-agent-scanner.md`：B-first 规则匹配与 bounded Agent assessment 的实施计划，已完成并合入 `main`。
- `2026-08-30-real-nvda-dogfood-design.md`：Phase 1.5 真实 NVDA 历史回放的已确认产品与技术设计。
- `2026-08-30-real-nvda-dogfood.md`：Parser-first 资料解析、候选审核与真实 Source Pack 回放实施计划。
- `2026-09-01-live-source-calibration-design.md`：基于真实 SEC artifacts 的 company-generic 校准设计。
- `2026-09-01-live-source-calibration.md`：XBRL context、PDF narrative、bounded diagnostics 和 checkpoint reset 实施计划。
