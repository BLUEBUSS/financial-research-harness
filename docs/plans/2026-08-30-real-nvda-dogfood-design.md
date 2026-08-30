# Phase 1.5 Real NVDA Dogfood Design

> 状态：Accepted
>
> 日期：2026-08-30
>
> Reference case：NVDA；运行时与协议保持 company-generic

## 1. 目标

用一组固定、真实、可重复获取的官方资料，验证 Financial Research Harness 能否完成：

```text
原始资料
  -> 代码下载、去重和解析
  -> 可定位的 FactCandidate
  -> 人工复核高影响候选
  -> Verified Fact 与初始 Baseline
  -> 下一季度资料和外部官方证据
  -> B-first + bounded A 变化分析
  -> UpdateProposal 与新 Baseline
  -> 新线程恢复
```

第一目标是可信度与实际可用性，不是最大自动化率。

## 2. 核心原则：Parser first, reasoning last

主研究 Agent 的上下文只用于比较、因果分析、反方研究和判断，不承担繁琐的文档搬运与解析。

以下工作必须由代码在 Agent 调用前完成：

- 下载与内容 hash；
- 文档类型识别；
- HTML 正文清理；
- Inline XBRL 和表格抽取；
- PDF 逐页文本抽取；
- 标题、章节、页码和原文 locator；
- 文本分段、去重和索引；
- 项目配置驱动的候选筛选；
- 候选/原文/来源的指针组装。

主研究 Agent 默认只能看到：

- manifest 和覆盖度；
-人工确认的 Verified Facts；
- 当前 Claims、Watchpoints 和 Relationships；
- prepared deltas；
- 为本轮问题选择的极小原文片段。

原始 PDF、完整 HTML、完整 XBRL 和整篇 transcript 不进入主 Agent 上下文。只有用户明确要求核对原文时，才按 locator 读取局部片段。

## 3. 三种数据状态

```text
ParsedArtifact
  -> FactCandidate
  -> VerifiedFact
```

### 3.1 ParsedArtifact

代码生成的文档结构，不包含投资判断：

- document id/hash；
- source class；
- section/page/table；
- normalized text；
- XBRL concept/value/unit/period；
- source locator；
- parser name/version；
- warnings 和 coverage。

### 3.2 FactCandidate

代码依据项目 extraction rules 从 ParsedArtifact 中筛出的候选：

- 不自动成为 Fact；
- 带完整原文、locator 和提取规则；
- 带 risk tier；
- 状态为 `pending_review | accepted | modified | rejected | deferred`；
- 每次审核保留 before/after、用户理由和时间。

### 3.3 VerifiedFact

只有 `accepted/modified` 的高影响 FactCandidate 才能进入 Verified Fact。

低风险 metadata 可以自动写入：

- URL、hash、发布时间、文档类型；
- 公司 identity、报告周期、章节/页码索引；
- parser 状态、覆盖度和缺失项。

## 4. 真实研究目录

默认建议路径：

```text
C:\Users\Administrator\Research\NVDA
```

路径由用户配置，不能硬编码进运行时代码。

研究目录不放入代码仓库。代码仓库只保存通用程序、测试、manifest 模板和不含受限原文的 expected records。

```text
NVDA/
  research-project.yaml
  AGENTS.md
  source-pack.yaml
  source-pack.lock.json
  sources/
  extracted/
  candidates/
    pending/
    accepted/
    rejected/
    deferred/
  research/
  changes/
  proposals/
  reports/
  corrections/
  .research/
```

## 5. 固定 Source Pack

### 5.1 Baseline

1. NVIDIA FY2024 Form 10-K
   - `https://www.sec.gov/Archives/edgar/data/1045810/000104581024000029/nvda-20240128.htm`
2. NVIDIA FY2025 Q1 Form 10-Q，period 2024-04-28
   - `https://www.sec.gov/Archives/edgar/data/1045810/000104581024000124/nvda-20240428.htm`

### 5.2 Update window

3. NVIDIA FY2025 Q2 Form 10-Q，period 2024-07-28
   - `https://www.sec.gov/Archives/edgar/data/1045810/000104581024000264/nvda-20240728.htm`
4. Microsoft FY2024 Annual Report
   - `https://www.microsoft.com/investor/reports/ar24/`
5. TSMC Q2 2024 Earnings Call Transcript
   - `https://investor.tsmc.com/english/encrypt/files/encrypt_file/reports/2024-08/5122725a56670882d777a8e8bfe0ed247cc55330/TSMC%202Q24%20Transcript.pdf`

所有下载均按需执行。代码仓库不提交完整第三方资料。下载后生成本地 lock：最终 URL、observedAt、ETag/Last-Modified（如有）、文件大小和 SHA-256。

SEC 请求必须使用用户配置的合规 User-Agent，不在代码或文档中写入真实个人邮箱。

## 6. 第一版研究对象

### 6.1 Claims

1. 需求侧：云厂商 AI CapEx 持续支撑 NVIDIA 数据中心需求。
2. 供给侧：先进封装与关键供应能力决定需求转化为收入的速度。

### 6.2 Watchpoints

- NVIDIA 数据中心收入与增长；
- NVIDIA 毛利率、指引和供给风险；
- Microsoft AI/Cloud 基础设施 CapEx；
- TSMC CoWoS/先进封装能力。

### 6.3 Relationships

- Microsoft -> NVIDIA：客户 AI 基础设施需求；
- TSMC -> NVIDIA：晶圆制造关系；
- TSMC advanced packaging -> NVIDIA delivery：先进封装对交付能力的约束。

## 7. Baseline 范围

首版不追求完整公司百科。目标是：

- 两条 active Claims；
- 8–12 条人工确认 Verified Facts；
- 3–4 个 Watchpoints；
- 约 3 条关键 Relationships；
- 明确的 coverage 和 open questions；
- 一次用户确认 Baseline。

## 8. Candidate 抽取策略

### 8.1 结构化财务候选

代码从 Inline XBRL/表格提取：

- revenue；
- data center revenue；
- gross margin；
- management guidance 中可确定的数字与 period；
- 单位和同比/环比口径。

XBRL concept/标签映射由 company profile/config 提供，运行时解析器不写 NVIDIA 专属分支。

### 8.2 叙事候选

代码根据 Watchpoint 配置中的 entity、predicate、section 和关键词选择小段原文，例如：

- `capital expenditures`、`AI infrastructure`；
- `CoWoS`、`advanced packaging`、`capacity`；
- `supply`、`demand`、`lead time`。

候选筛选只说明“这段可能相关”，不自动断言其支持或反对 Claim。

Phase 1.5 不引入独立抽取 Agent。未来若规则召回不足，可以设计隔离的低成本 extractor，但其输出仍只能是 FactCandidate，不能污染主研究 Agent 上下文或直接写 Verified Fact。

## 9. 审核流程

CLI/Markdown 批量展示候选，每条支持：

- accept；
- modify；
- reject；
- defer。

审核页必须显示：

- normalized candidate；
- source class；
- publishedAt/asOf/period/unit；
- section/page/table；
- 原文片段；
- parser/rule version；
- validation warnings；
- 可能关联的 entity/predicate，但不预填 Claim impact。

高影响 Facts 必须人工确认。审核结果保存为项目状态和 regression fixture。

## 10. 历史回放

### Baseline run

使用 NVIDIA 10-K + Q1 10-Q：

1. 下载并解析；
2. 生成候选；
3. 人工确认 8–12 Facts；
4. 建立两条 Claims、Watchpoints 和 Relationships；
5. promote Baseline。

### Update run

加入 NVIDIA Q2 10-Q、Microsoft FY2024 Annual Report、TSMC Q2 transcript：

1. 解析新资料；
2. 审核高影响候选；
3. prepare delta；
4. B-first matcher；
5. bounded A 对 matched/unresolved delta 做结构化 assessment；
6. commit Change；
7. 用户接受、修改和拒绝 Proposal；
8. 形成新 accepted Baseline；
9. 新线程恢复。

## 11. 评测与完成标准

第一阶段优先评测：

- FactCandidate precision；
- source locator 可解析率；
- 数值、单位、period、entity 正确率；
- 高影响候选人工修改/拒绝原因；
- parser coverage 和失败记录。

完成标准：

1. 一次完整真实历史回放；
2. 三次重复 dogfood 日志；
3. 新线程能恢复同一 Baseline；
4. 同一 Source Pack 重跑结果稳定；
5. 每条 Verified Fact 可回到原文；
6. 解析失败不会静默消失；
7. 记录变化误报、漏报和用户 Proposal 决策；
8. 不把实时监控或前端包装成已完成。

## 12. 非目标

- 不建设全自动爬虫；
- 不默认抓取全网新闻或研报；
- 不把整篇文档放入主 Agent 上下文；
- 不建设向量数据库；
- 不开发专业前端；
- 不做 K 线、云端和多用户；
- 不提交真实凭据或受限制原文；
- 不将 NVDA 专属规则写入通用 runtime。

