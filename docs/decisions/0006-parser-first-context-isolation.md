# ADR-0006：Parser-first 与主研究 Agent 上下文隔离

> 状态：Accepted
>
> 日期：2026-08-30

## 背景

真实财报、网页和 transcript 体积大、格式复杂。让主研究 Agent 承担下载、清洗、分页、表格识别和全文筛选，会浪费上下文并降低真正的比较与推理质量。

## 决策

采用 Parser-first：

1. 代码完成下载、hash、去重、HTML/PDF/XBRL 解析、章节/页码定位、切分和候选筛选；
2. 主研究 Agent 不接收完整原始文档；
3. 代码生成 FactCandidate，保留原文、locator、parser/rule version 和风险等级；
4. 高影响 Candidate 必须人工 accept/modify 后才能进入 Verified Fact；
5. 低风险 metadata 可以自动写入；
6. 主 Agent 只读取 Verified Facts、研究状态、prepared deltas 和按需小片段；
7. Phase 1.5 不引入独立文档抽取 Agent；未来如引入，必须隔离上下文且只能生成候选。

## 结果

主 Agent 的上下文预算用于研究推理而非文档搬运；事实提取更可重复、可测试、可定位。代价是需要维护 parser、company extraction profile、Candidate 审核和版本迁移。

## 安全与信任

- 原始文件只追加；
- parser 输出不是 Verified Fact；
- locator 必须包含文档 hash 和位置；
- 凭据不进入项目目录；
- 网络测试与离线单元测试分离；
- 解析失败和低覆盖必须显式记录。

