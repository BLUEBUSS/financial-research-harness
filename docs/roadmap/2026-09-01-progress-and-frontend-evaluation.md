# Overall Progress and Frontend Evaluation Roadmap

> 日期：2026-09-01

## 总体进展

| 工作流 | 状态 | 当前证据 |
| --- | --- | --- |
| Research Core / trust boundaries | 已完成 | offline tests、tamper/concurrency/fail-closed gates |
| Parser-first ingestion | 已完成真实 baseline 校准 | 两份 SEC baseline 已锁定；xbrl-v2 consolidated locators 10/10 |
| Candidate review / Fact promotion | 已完成真实 baseline 审核 | 10/10 用户接受；10 个 Verified Facts 已晋升 |
| Baseline/update/scanner/proposal | 离线完成 | synthetic five-source replay + new baseline pointer |
| Real NVIDIA baseline | 已接受 | 10 Facts；2 active Claims v2；3 Relationships；4 Watchpoints；evidenceStrength 保持 insufficient |
| Real update / three sessions | 未开始 | acceptedBaselineId 已建立；live SEC 环境仍需核验 |
| Custom frontend | 最小 Review Console 已完成浏览器验收 | same-origin local API + React/Vite；Overview/Review/Evidence/Baseline；项目 E2E 与真实 NVDA 只读 gate |

## 下一产品里程碑

### Milestone A：真实 baseline 可审核

- 8–12 个 company-scoped Facts；
- value/unit/period/entity/locator 完整；
- warnings 有界且可展开审计；
- 用户能逐条 accept/modify/reject/defer；
- baseline 必须显式确认。

### Milestone B：最小 Review Console

使用真实 NVDA project state，不使用 mock 作为主演示数据。第一版页面：

1. Project Overview；
2. Source Coverage；
3. Candidate Inbox；
4. Candidate Detail + provenance；
5. Review action；
6. Baseline confirmation。

Change Inbox / Proposal review 紧随真实 update；Chat 与复杂专业图表延后。

当前最小界面已覆盖上述 1–6 项，并通过 1440/1366/1024/720 浏览器检查。下一产品里程碑仍是 Real update -> Change Inbox -> Proposal Review；本次前端完成不改变该 pending 边界。

## 用户前端评测方式

默认测试环境建议：Windows 桌面，1440p，Chrome/Edge，本地单用户，无登录系统。

每轮评测记录 1–5 分及文字原因：

- **Time to trust**：多久能判断一条候选是否可信；
- **Information density**：信息是否过密或过稀；
- **Citation clarity**：能否快速理解来源与 locator；
- **Action confidence**：执行 accept/modify/reject/defer 是否有把握；
- **Context continuity**：重新打开项目能否恢复研究状态；
- **Visual professionalism**：是否符合专业投研工作台预期。

调试材料包括：截图、当前 candidate ID、source/locator、review action、前后状态 hash、UI event log；不记录原始全文或环境变量值。

## 后续需要用户同步的信息

在开始 Review Console 设计时一次性确认：

1. 主要屏幕分辨率和浏览器；
2. 偏好的专业信息密度；
3. Candidate Inbox 默认排序；
4. modify 使用表单还是 JSON/高级模式；
5. 是否需要中英双语字段；
6. 你最想用 3–5 分钟 Demo 展示的完整操作路径。

上述默认项已经确认；第一轮前端评测将在真实 accepted Baseline 上进行。
