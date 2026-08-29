# 可信度、变化检测与 Evals 设计 v0.1

> 状态：Accepted design
>
> 日期：2026-08-29

## 1. 核心原则

金融研究输出可能影响真实资金决策。系统的首要目标不是生成更自信的答案，而是让事实、证据、推断、冲突、未知项和用户判断可区分、可检查、可追溯。

```text
原始来源
  -> 来源身份与时间
  -> 可定位事实
  -> 证据关系
  -> 影响分析
  -> 更新提案
  -> 用户确认后的长期判断
```

任何环节缺失，都不能通过更流畅的语言掩盖。

## 2. 信息与信任状态

### 2.1 来源类别

| 类别 | 示例 | 默认信任边界 |
| --- | --- | --- |
| `primary` | SEC filing、公司 IR、正式电话会文本 | 可作为公司披露事实，但仍需检查时间与口径 |
| `verified_external` | 两个独立来源支持的产业链信息 | 可作为外部证据，保留外部验证标签 |
| `external_signal` | 单一媒体、研报、社交信息、传闻 | 只能作为待核验信号 |
| `user_material` | 用户笔记、假设、上传材料 | 保留作者与性质，不能自动冒充外部事实 |

### 2.2 证据升级

```text
external_signal
  -> 查找一手来源
      -> 找到：primary-backed evidence
      -> 未找到：查找第二个独立来源
          -> 独立且一致：verified_external
          -> 同源转载：仍为 external_signal
          -> 冲突：conflicted
```

系统不能用“两个 URL”代替“两个独立来源”。

### 2.3 来源独立性

第一版采用规则优先、Agent 解释的组合：

1. 提取域名、作者、发布时间、引用链接和声明主体；
2. 检查是否引用同一原始公告、采访、研究或匿名消息；
3. 对高度相似文本执行转载/聚类检测；
4. 记录 `upstreamSourceId`；
5. 规则无法判断时由 Agent 给出理由；
6. 不确定时不得升级为独立来源。

## 3. Fact 质量门

一条 Fact 至少需要：

- subject entity；
- predicate 和 value；
- source document id；
- source locator；
- publishedAt/observedAt/asOf 中适用的时间；
- 适用 period 和 unit（如需要）；
- extraction status；
- 冲突状态。

以下情况不得成为无条件事实：

- 没有原始定位；
- source missing；
- 资产 identity 不明确；
- 数值单位或周期不明确；
- stale 数据被用于当前判断；
- 外部信号尚未通过来源门槛；
- Agent 根据上下文自行补齐缺失数字。

## 4. Claim 信任模型

Claim 的两类信号必须分开：

### 4.1 Evidence Strength

- `insufficient`：没有足够证据；
- `weak`：证据有限或只来自待核验来源；
- `moderate`：有一手事实或多项一致证据，但仍有明显缺口；
- `strong`：多个高质量证据在适用时间和口径内支持；
- `conflicted`：高质量证据相互冲突。

### 4.2 User Conviction

- `low`；
- `medium`；
- `high`。

用户确信程度不是系统计算出的事实，必须附带用户或经用户确认的理由。

### 4.3 Challenge Policy

根据 10B，反方内容不作为所有 Claim 的硬性字段。

以下情况触发 `challengeStatus=recommended`：

- Claim materiality 高；
- 用户确信程度高但证据强度不足；
- Claim 长时间未复核；
- 新证据与原 Claim 方向相反；
- Claim 对多个下游判断产生影响；
- 来源高度集中。

## 5. 变化扫描

### 5.1 输入

- 最近一次用户确认 Baseline；
- 当前已验证 Facts、Relationships、Events；
- 新导入材料；
- 当前 Claims、Watchpoints 和资料缺口；
- 项目纠正规则。

### 5.2 处理流程

```text
导入新资料
  -> hash / 去重 / 版本识别
  -> 解析与 Fact 提取
  -> 来源分类与独立性判断
  -> 新旧 Fact / Relationship / Event diff
  -> 与 Claim / Risk / Catalyst / Invalidation / Watchpoint 关联
  -> 硬规则过滤与 materiality 候选
  -> Agent 生成影响解释
  -> 证据和引用校验
  -> Changes Inbox
```

### 5.3 变化分类

- `strengthen`：新证据加强已有 Claim；
- `weaken`：新证据削弱但未证伪 Claim；
- `invalidate`：命中明确证伪条件或根本性反证；
- `no_material_impact`：新信息存在，但没有实质改变研究状态；
- `uncertain`：证据冲突或不足，无法确定方向；
- `new_claim`：新信息提出此前未记录但值得研究的判断；
- `gap_closed`：填补已知资料或研究缺口。

### 5.4 Materiality

规则负责硬门槛，模型负责影响解释。

规则输入包括：

- 是否命中证伪条件；
- 是否改变公司指引或关键财务口径；
- 是否影响 active/high-conviction Claim；
- 是否影响关键客户、供应和产能关系；
- 是否触发 Watchpoint；
- 是否填补关键缺口；
- 来源等级和冲突状态；
- 影响范围和时间跨度。

Materiality 输出：`low | medium | high | critical`，必须同时给出 `materialityReasons`。

### 5.5 收件箱策略

- `high` 和 `critical` 默认展开；
- `medium` 和 `low` 默认折叠；
- 与当前研究状态无关联的信息不进入收件箱；
- `uncertain` 高影响冲突不能因为方向不明而被隐藏；
- 同一事件的多个来源聚合为一个 Change；
- 每个 Change 保留全部来源、共同上游和冲突。

## 6. 自动写入与用户确认

### 6.1 可自动更新

- SourceDocument 索引；
- file hash 和版本；
- 覆盖状态；
- 通过质量门的客观 Fact；
- 解析和来源验证状态；
- Changes Inbox 项目。

### 6.2 必须生成 Proposal

- active Claim 的 statement/status；
- 用户确信程度；
- 风险、催化剂和证伪条件；
- 需要用户承担的研究结论；
- 将外部变化升级为长期判断；
- 删除或归档长期研究状态。

### 6.3 Proposal Review

用户可以：

- `accept`；
- `modify`；
- `reject`；
- `defer`。

每次处理保存 before、after、evidence、rationale、用户操作和时间。拒绝和修改原因进入项目纠正规则和评测集。

## 7. 错误和降级

### 7.1 解析失败

- 原始文件保留；
- `parseStatus=failed/partial`；
- 不生成无来源 Fact；
- 收件箱显示覆盖缺口，不把解析失败当成没有变化。

### 7.2 来源不可访问

- 保留上次可验证状态；
- 标记 freshness；
- 不自动删除历史证据；
- 当前结论必须显示资料时点。

### 7.3 模型影响分析失败

- 保存确定性 diff；
- Change 状态为 `uncertain`；
- 不生成自动 Proposal；
- 允许用户重试或手动调查。

### 7.4 冲突证据

- 不自动择一；
- 形成 conflict group；
- 展示双方来源、时间和口径；
- 高影响冲突进入收件箱。

## 8. MVP Fixture

第一版选择一组固定真实历史材料：

1. 一份已建立 NVDA Baseline 所需的旧官方资料；
2. 一份作为“新变化”的 NVDA 官方披露；
3. 一条或一组真实客户/产业链材料；
4. 至少一个同源转载反例；
5. 至少一个证据冲突或不足案例；
6. 至少一条无实质影响的新信息。

具体文件在实施前通过来源、再分发权限、稳定性和解析质量筛选。评测 fixture 可以只保存允许再分发的片段、结构化事实或下载脚本，不默认提交受版权限制的完整第三方材料。

## 9. Evals

### 9.1 基础门槛：Fact Extraction Accuracy

检查：

- 数值；
- 单位；
- period；
- subject identity；
- source locator；
- 时间边界；
- 缺失和冲突。

关键事实错误应按高严重度处理，不能被平均指标掩盖。

### 9.2 核心指标一：Claim-level Citation Completeness

定义：需要证据的 Claim/Change 关键句中，具备有效 EvidenceLink 和可解析 source locator 的比例。

同时检查：

- 引用是否真的支持该句；
- 是否错引；
- 是否引用 stale 或错误资产；
- 是否把外部信号标成已验证事实。

### 9.3 核心指标二：Change Impact Classification Accuracy

对固定 golden cases 评测：

- strengthen；
- weaken；
- invalidate；
- no material impact；
- uncertain；
- new claim；
- gap closed。

需要同时评测方向和受影响 Claim 是否正确。

### 9.4 核心指标三：Changes Inbox False Positive Rate

定义：进入重要变化收件箱、但人工判断与现有研究状态没有实质关系的变化比例。

目标不是用更严格过滤制造低误报，同时漏掉关键事件。因此需要同时记录关键事件 miss count，第一版先以 case review 方式报告，不急于形成单一综合分数。

### 9.5 用户纠正闭环

每次用户 `modify/reject` 记录：

- 原输出；
- 用户修改；
- 错误类型；
- 根因候选；
- 项目纠正规则；
- 新增 regression case。

纠正只进入当前项目规则，不自动扩散为未经验证的全局记忆。

## 10. Demo 验收

Demo 必须现场证明：

- 使用真实历史材料；
- 新信息不是简单摘要；
- 系统定位受影响的具体 Claim；
- 关键句可以展开到原始来源；
- 同源转载不会被当作双重验证；
- 一条信息被正确判为无实质影响；
- 用户接受一项 Proposal、拒绝一项 Proposal；
- 拒绝后 active Claim 保持不变；
- 新 Baseline 能在后续线程恢复。

第一版 Demo 不展示 K 线。

