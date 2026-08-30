# ADR-0005：B-first 规则准入与受控 Agent 评估

> 状态：Accepted
>
> 日期：2026-08-30

## 背景

当前 scanner 可以分组新 Fact，但测试 fixture 把 `affectedClaimIds`、`classificationHint`、`materialityHint` 和 `evidenceLinkIds` 预先写进输入。它验证了编排，却没有证明系统能够从新事实推导 Claim 影响。

纯 Agent 评估具有较高的新信号召回，但难以直接承担高可信收件箱准入；纯规则匹配可审计、可复现，但容易漏掉中文改写、复杂产业链传导和新 Claim。

## 决策

采用 B-first + bounded A：

1. 确定性层比较 accepted baseline 与当前 Facts、Relationships 和 Events，产生完整 delta；
2. 通用 Watchpoint、EvidenceLink、Relationship 和项目规则负责高可信候选匹配；
3. 规则命中结果经过 source、citation、conflict 和 materiality gate 后才能进入 Changes Inbox；
4. 未命中 delta 进入 unresolved queue，不静默丢弃；
5. Codex Agent 只对 bounded prepared delta 生成结构化 ImpactAssessment；
6. Research Core 不直接调用模型，只验证 assessment 中的对象引用、来源、证据、materiality floor 和 provenance；
7. Agent 不能降低规则 materiality floor，不能把冲突证据改成方向性结论，不能直接修改 active Claim；
8. 所有长期判断仍通过用户确认的 UpdateProposal。

## Phase 1 规则边界

第一批只实现 company-generic 规则：

- EvidenceLink 的 Fact/Claim 精确关系；
- Watchpoint 的结构化 entity/predicate/event 条件；
- Relationship 与 source lineage 指针；
- explicit invalidation、conflict、gap closure 和 source-policy gate；
- unresolved queue。

不得加入 NVDA、GPU、HBM、CoWoS 或任何公司专属代码路径。公司差异只能来自 project objects、Watchpoints、Relationships、rules/config 和 fixture。

## Assessor provenance

每个 assessment 必须保存：

- project、run、baseline 和 delta id；
- assessor kind、model、schema/prompt/ruleset version；
- input object ids、source locators、content hashes 和 context selection reasons；
- structured output、output hash 和 validator result；
- materiality floor、conflict/unresolved/exclusion reasons；
- 后续用户 decision、rationale 和 correction/eval linkage。

## 结果

高信任变化由确定性准入保护，复杂和新颖变化仍可利用 Codex 的语言与推理能力；代价是 scanner 需要拆分 prepare、assess、validate/commit 阶段，并维护 unresolved queue 与 provenance。

## 非目标

- 本批不实现真实历史原始材料下载/解析 E2E；
- 不在 Research Core 内调用模型；
- 不开发前端；
- 不修改 Codex Core；
- 不把 fixture expected labels 当生产输入。

