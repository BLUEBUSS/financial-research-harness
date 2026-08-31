# Live Source Calibration Design

> 状态：Approved
>
> 日期：2026-09-01
>
> 证据来源：真实 NVIDIA FY2024 10-K 与 FY2025 Q1 10-Q；不提交原始文件

## 1. 当前事实

Phase 1.5 离线 gate 已通过并合入 `main@d439563`。正式研究目录已经初始化为：

```text
C:\Users\Administrator\Research\NVDA
```

首次真实 baseline run 已完成下载和解析：

- 两个 SEC 官方来源完成 SHA-256 锁定；
- 生成 6,753 个 ParsedArtifacts；
- source metadata 均为 `partial`，解析缺口显式保留；
- 没有 Fact、没有 accepted baseline、没有自动研究判断；
- FactCandidate 数量为 0。

零候选不是下载失败，而是离线 fixture 与真实披露结构之间存在以下契约差异：

1. NVIDIA 使用 `us-gaap:Revenues`，不是 profile 中的 `us-gaap:Revenue`；
2. 实际货币单位是 `iso4217:USD`，不是 `USD`；
3. 同一 XBRL concept 同时存在 consolidated 与 dimensional contexts；
4. SEC filing 的 HTML 正文主要位于 layout tables，当前 HTML parser 没有形成可用 narrative `text_block`；
5. TSMC transcript 会形成 `pdf_page_text`，当前 narrative rule 只支持 `text_block`；
6. Agent-facing baseline summary 包含数百条重复 parser warnings，虽然没有原文泄漏，但不够 bounded。

## 2. 方案比较

### 方案 A：配置硬编码 context/table 编号

例如直接使用 `c-1`、`table_60`。实现最快，但这些编号随 filing 改变，属于 NVDA/单文件特例，不能成为 Research Harness 契约。

### 方案 B：通用 context semantics + profile calibration（采用）

解析器保留 XBRL dimensions 和 context scope；profile 选择 consolidated facts。增加 PDF narrative rule，并把完整 diagnostics 与 Agent-facing summary 分层。它解决当前真实阻塞，同时保持 company-generic。

### 方案 C：立即实现完整 SEC semantic section parser

可以恢复 MD&A/Risk Factors 等叙事章节，但要处理 layout tables、样式标题、跨节点文本和不同 filing 模板，范围明显大于本轮 8–12 Facts baseline 验证。

## 3. 已批准设计

### 3.1 XBRL context semantics

`xbrl_fact` 增加：

```text
contextScope: consolidated | dimensional | other
dimensions[]:
  kind: explicit | typed
  dimension: QName
  member: bounded normalized value
```

规则：

- 没有 segment/scenario dimension 的 context 才能标记 `consolidated`；
- 存在 `explicitMember` 或 `typedMember` 时标记 `dimensional`；
- 存在无法解释的 segment/scenario 结构时标记 `other`，不得猜成 consolidated；
- context semantics 进入 artifact schema、hash 和 locator provenance；
- parser version 升为 `xbrl-v2`，旧 v1 artifact 保留但不被新 run 误用。

Extraction profile 的 XBRL rule 增加声明式 context filter。NVIDIA revenue/gross-profit rules 使用：

```text
concepts: [us-gaap:Revenues]
expectedUnits: [iso4217:USD]
allowedContextScopes: [consolidated]
```

以及：

```text
concepts: [us-gaap:GrossProfit]
expectedUnits: [iso4217:USD]
allowedContextScopes: [consolidated]
```

按当前真实材料预期形成约 10 条 baseline 候选：10-K 三个年度的 Revenues/GrossProfit，加 Q1 当前及可比季度的 Revenues/GrossProfit。

### 3.2 Narrative artifact compatibility

第一版增加 `pdf_page_text` narrative rule：

- literal keyword matching；
- company/source scope；
- keyword-centered excerpt，硬上限 600 字；
- page-aware locator；
- 仍不生成 direction、materiality 或 Claim impact。

TSMC packaging rule 切换为该类型。完整 SEC layout-table section reconstruction 明确延后；NVIDIA baseline 先以可信结构化 Facts 验证人工 review。

### 3.3 Bounded diagnostics

完整 parser diagnostics 保存在内部 diagnostics/manifest 文件。Agent-facing result 只包含：

- warning/diagnostic 总数；
- 按稳定 code 聚合的 counts；
- 每类最多少量 bounded samples；
- diagnostics path/hash；
- nextRequiredAction。

不再把数百条逐 fact warning 直接写入 CLI response。完整信息仍可审计，不进入主 Agent 上下文。

### 3.4 Safe recalibration

新增显式 checkpoint archive/reset：

```text
research dogfood reset <project> --window baseline --reason <reason>
```

约束：

- archive 当前 checkpoint，不覆盖；
- 保留 content-addressed originals、source lock、metadata 和旧 parser artifacts；
- 已存在 review event、promoted Fact 或 accepted baseline 时默认拒绝 reset；
- 当前真实 run 为 0 candidates / 0 Facts / no baseline，可安全 archive 后重跑；
- 新 run 必须使用新 parser/profile hashes。

## 4. 验收标准

1. Synthetic dimensional/consolidated contexts 正确分类且 hash 稳定；
2. consolidated rule 不生成任何 dimensional candidate；
3. PDF narrative excerpt 包含命中 keyword，locator 指向正确页；
4. CLI dogfood summary 保持 bounded，完整 diagnostics 可按 path 审计；
5. checkpoint reset 保留 originals/lock，拒绝覆盖人工 review/Facts/baseline；
6. 真实 baseline 重跑生成 8–12 个 pending candidates；
7. 候选只包含 NVIDIA consolidated Revenues/GrossProfit，unit/period/entity/locator 完整；
8. 系统仍停在人工 review，不自动写 Fact 或 accepted baseline。

## 5. 前端影响

真实 baseline 生成 8–12 条候选后，下一产品阶段立即进入最小 Review Console，而不是继续堆后端能力。

第一版前端只覆盖：

- Project Overview：baseline、来源、coverage、parser gaps；
- Candidate Inbox：风险等级、数值、unit、period、source class；
- Candidate Detail：bounded excerpt、locator、parser/profile provenance；
- Review Actions：accept / modify / reject / defer；
- Baseline Promotion：Facts/Claims/Watchpoints/Relationships 快照确认；
- 后续扩展 Change Inbox 与 Proposal review。

不在第一版做聊天主页重构、K 线、组合、多用户或复杂可视化。
