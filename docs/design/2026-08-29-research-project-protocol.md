# Research Project Protocol v0.1

> 状态：Accepted design
>
> 日期：2026-08-29
>
> 首个 profile：Company / NVDA

## 1. 目标

Research Project Protocol 定义一个本地公司研究目录如何保存原始资料、结构化事实、长期研究状态、变化、提案和派生报告。

协议必须满足：

- 用户直接读取；
- 可迁移；
- 可版本控制；
- 可由 SQLite 重建索引；
- 不依赖某个 Agent Harness；
- 高信任状态可审计；
- 大量原始资料不被默认注入模型上下文。

## 2. 存储分层

### 2.1 Evidence Plane：证据原件

保存原始 PDF、HTML、表格、电话会文本和用户导入文件。原始文件只追加，不在原路径覆盖。

### 2.2 Research State Plane：长期研究状态

保存用户可读、可审阅的公司档案、Claim、关系、事件、观察点、用户笔记和决策。它们是项目的长期事实源。

### 2.3 Derived Plane：派生产物

保存解析文本、结构化抽取、摘要、比较结果和报告。派生产物必须保留对原始文件的引用。

### 2.4 Runtime Plane：运行索引

保存 SQLite、缓存、临时文件、运行日志和搜索索引。这些内容可以删除并根据前三层重建，不能成为唯一事实源。

## 3. 推荐目录

```text
NVDA/
  AGENTS.md
  research-project.yaml
  README.md

  sources/
    official/
      nvda/
        sec/
          10-k/
          10-q/
          8-k/
        ir/
          earnings/
          presentations/
          transcripts/
    external/
      customers/
      suppliers/
      competitors/
      industry/
      policy/
    user/
      uploads/
      notes/

  extracted/
    documents/
      <document-id>/
        content.md
        facts.jsonl
        metadata.json
        parse-log.json

  research/
    company/
      business.md
      financials.md
      management.md
      customers.md
      supply-chain.md
      competition.md
      risks.md
    claims/
      <claim-id>.md
    relationships/
      <relationship-id>.md
    events/
      <event-id>.md
    watchpoints/
      <watchpoint-id>.md
    notes/
      <note-id>.md
    coverage.md
    open-questions.md

  changes/
    inbox/
      <change-id>.md
    reviewed/
      <change-id>.md
    runs/
      <run-id>.json

  proposals/
    pending/
      <proposal-id>.md
    accepted/
      <proposal-id>.md
    rejected/
      <proposal-id>.md

  reports/
    briefs/
    deep-dives/
    memos/

  corrections/
    project-rules.yaml
    eval-cases.jsonl

  .research/
    schema-version
    index.sqlite
    cache/
    logs/
    locks/
```

## 4. 路径规则

- 所有协议路径均相对于项目根目录；
- manifest 不接受绝对路径和 `..`；
- 原始文件导入后生成稳定 document id；
- 文件重命名不改变 document id；
- `.research/` 是运行状态，不作为用户长期研究真相；
- 产品统一项目目录和用户任意选择目录都使用同一协议；
- 原始资料目录默认只读，Agent 不得直接修改。

## 5. Manifest

根目录 `research-project.yaml` 是协议入口。

```yaml
kind: financial-research-project
version: 1
id: project_nvda
name: NVIDIA Corporation Research
profile: company
language: zh-CN
createdAt: 2026-08-29T00:00:00Z
updatedAt: 2026-08-29T00:00:00Z
status: active

primaryEntityId: entity_nvda
entities:
  - entity_nvda

sourcePolicy:
  primaryPreferred: true
  externalIndependentSourcesRequired: 2
  preserveExternalVerificationLabel: true

automation:
  scanMode: manual
  factWrites: automatic
  thesisWrites: requireConfirmation

context:
  maxDocuments: 12
  maxCharacters: 48000
  defaultStatePaths:
    - research/coverage.md
    - research/open-questions.md
    - research/claims/
    - research/watchpoints/
```

第一版 `scanMode` 为 `manual`。未来可以增加 `scheduled` 和 `event_driven`，但不能改变写权限默认值。

## 6. 对象模型

以下接口表达语义，不预先绑定具体 TypeScript 文件布局。

### 6.1 Project

```ts
interface ResearchProject {
  id: string;
  name: string;
  profile: "company";
  primaryEntityId: string;
  status: "active" | "paused" | "archived";
  acceptedBaselineId?: string;
  createdAt: string;
  updatedAt: string;
}
```

### 6.2 Entity

```ts
interface Entity {
  id: string;
  type: "company" | "security" | "product" | "technology" | "market" | "policy_body";
  name: string;
  aliases: string[];
  identifiers: Record<string, string>;
}
```

证券 identity 不只使用 ticker。至少保留资产类别、venue、currency 和稳定标识，避免现金股票与衍生品混淆。

### 6.3 SourceDocument

```ts
interface SourceDocument {
  id: string;
  title: string;
  sourceClass: "primary" | "verified_external" | "external_signal" | "user_material";
  publisher: string;
  sourceUrl?: string;
  publishedAt?: string;
  observedAt: string;
  effectivePeriod?: string;
  originalPath: string;
  extractedPath?: string;
  contentHash: string;
  upstreamSourceId?: string;
  parseStatus: "pending" | "parsed" | "partial" | "failed";
}
```

### 6.4 Fact

```ts
interface Fact {
  id: string;
  subjectEntityId: string;
  predicate: string;
  value: unknown;
  unit?: string;
  period?: string;
  asOf?: string;
  sourceDocumentId: string;
  sourceLocator: string;
  extractionStatus: "extracted" | "reviewed" | "corrected";
  conflictGroupId?: string;
}
```

Fact 必须带来源定位。没有来源定位的模型陈述不能升级为外部事实。

### 6.5 Claim

```ts
interface Claim {
  id: string;
  title: string;
  statement: string;
  horizon?: string;
  status: "draft" | "active" | "challenged" | "invalidated" | "archived";
  evidenceStrength: "insufficient" | "weak" | "moderate" | "strong" | "conflicted";
  userConviction?: "low" | "medium" | "high";
  convictionReason?: string;
  evidenceLinks: string[];
  risks: string[];
  catalysts: string[];
  invalidationConditions: string[];
  openQuestions: string[];
  challengeStatus?: "not_needed" | "recommended" | "completed";
  userConfirmedAt?: string;
  version: number;
  updatedAt: string;
}
```

反方证据不是每条 Claim 的 schema 硬性必填项。高影响或高确信 Claim 的 `challengeStatus` 可以变为 `recommended`，提示用户或 Agent 执行挑战研究。

### 6.6 EvidenceLink

```ts
interface EvidenceLink {
  id: string;
  claimId: string;
  factId?: string;
  sourceDocumentId: string;
  stance: "supports" | "opposes" | "context" | "uncertain";
  sourceLocator: string;
  relevanceReason: string;
  freshness: "current" | "stale" | "unknown";
}
```

### 6.7 Relationship

```ts
interface Relationship {
  id: string;
  fromEntityId: string;
  toEntityId: string;
  type: "customer" | "supplier" | "competitor" | "partner" | "depends_on" | "exposed_to";
  status: "signal" | "verified_external" | "primary_verified" | "disputed";
  validFrom?: string;
  validTo?: string;
  evidenceLinks: string[];
}
```

### 6.8 Event

```ts
interface ResearchEvent {
  id: string;
  type: "filing" | "earnings" | "guidance" | "capacity" | "customer_capex" | "product" | "policy" | "other";
  title: string;
  occurredAt?: string;
  observedAt: string;
  entityIds: string[];
  sourceDocumentIds: string[];
  status: "signal" | "verified" | "conflicted";
}
```

### 6.9 Watchpoint

```ts
interface Watchpoint {
  id: string;
  title: string;
  description: string;
  relatedClaimIds: string[];
  triggerRule?: string;
  kind?: "monitor" | "risk" | "catalyst" | "invalidation" | "data_gap";
  match?: {
    entityIds?: string[];
    predicates?: string[];
    eventTypes?: ResearchEvent["type"][];
    relationshipIds?: string[];
  };
  status: "active" | "triggered" | "resolved" | "archived";
}
```

### 6.10 Change

```ts
interface ResearchChange {
  id: string;
  baselineId: string;
  eventIds: string[];
  affectedClaimIds: string[];
  classification:
    | "strengthen"
    | "weaken"
    | "invalidate"
    | "no_material_impact"
    | "uncertain"
    | "new_claim"
    | "gap_closed";
  materiality: "low" | "medium" | "high" | "critical";
  materialityReasons: string[];
  evidenceLinks: string[];
  status: "inbox" | "reviewed" | "dismissed" | "investigating" | "proposed";
}
```

### 6.11 UpdateProposal

```ts
interface UpdateProposal {
  id: string;
  changeId: string;
  targetObjectType: "claim" | "relationship" | "watchpoint" | "project_state";
  targetObjectId: string;
  before: unknown;
  after: unknown;
  rationale: string;
  evidenceLinks: string[];
  status: "pending" | "accepted" | "modified" | "rejected" | "deferred";
  reviewedAt?: string;
}
```

## 7. Markdown 对象格式

高信任、用户可编辑对象使用 YAML frontmatter + Markdown 正文。

```md
---
id: claim_nvda_dc_growth
type: claim
status: active
evidenceStrength: moderate
userConviction: medium
version: 3
updatedAt: 2026-08-29T00:00:00Z
---

# 数据中心需求仍处于结构性增长阶段

## Statement

……

## Evidence

- `evidence_001`
- `evidence_002`

## Risks

……

## Invalidation conditions

……
```

细粒度大批量 Fact 可以保存在 JSONL；Claim、Relationship、Event、Watchpoint、Change 和 Proposal 必须保留用户可读表示。

## 8. 基线与版本

- 每次用户确认一组长期状态后生成 Baseline；
- 变化扫描默认与最近一次用户确认 Baseline 比较；
- 每次运行也保存 run diff，用于诊断但不替代 Baseline；
- Claim 修改递增版本，保留 before、after、reason 和 evidence；
- 用户纠正保存到 `corrections/` 并进入后续评测集；
- Git 是可选的辅助版本工具，不是协议运行前提。

## 9. 写权限

| 区域 | 默认 Agent 权限 |
| --- | --- |
| `sources/` | 通过受控导入追加；不可覆盖原件 |
| `extracted/` | 可写派生产物和解析日志 |
| `research/company/` | 客观模块可生成提案或受控更新 |
| `research/claims/` | 未经用户确认不可改变 active 状态 |
| `research/relationships/` | 事实状态可升级；影响判断需提案 |
| `changes/` | 可写扫描结果；用户负责审阅状态 |
| `proposals/` | 可创建；接受/修改/拒绝由用户决定 |
| `reports/` | 可写派生报告 |
| `.research/` | Runtime 可写，可重建 |

## 10. 上下文规则

默认上下文由以下内容组成：

1. 项目 manifest；
2. 当前资料覆盖摘要；
3. 与问题匹配的 Claim 和 Watchpoint；
4. 最近相关 Change；
5. 必要的 EvidenceLink 摘要；
6. 用户本轮明确选择的文件。

不得默认递归读取全部 `sources/`。完整原件通过 pointer 按需读取。上下文选择需要返回入选项、排除原因和预算占用。
