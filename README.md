# Financial Research Harness

> 状态：Phase 1.5 离线 parser-first gate、calibration code、真实 NVIDIA 10 Facts review 与 initial Baseline 激活已完成；real update 与 live replay 仍 pending
>
> 建立日期：2026-08-29
>
> 当前原则：文档先行；在设计确认前不进入产品实现。

## 项目定位

这是一个独立的个人开发项目，目标是构建更适合长期金融投研的 Agent Harness。

项目不再以继续扩展 Antlyst 或复制 Codex 为目标，而是：

1. 以本地公司研究项目作为长期状态载体；
2. 复用 Codex 的通用 Agent 执行能力；
3. 建立与 Harness 无关的金融研究领域核心；
4. 让系统能够识别新证据影响了哪些既有判断；
5. 以可追溯、可确认、可审计的方式推进持续研究。

当前工作名只是描述性名称，不代表最终产品品牌。

当前稳定基线位于 `main`。NVDA 仅作为 Company Research Project Protocol 的首个 reference case / golden fixture；运行时代码、schema、目录初始化、MCP、Skill 和测试基础设施保持 company-generic。Phase 1.5 离线 gate、company-generic calibration code、真实 NVIDIA 10 Facts review 与初始 Baseline 激活已完成；real update、三次 session 和完整 live replay 仍 pending。

## 目标优先级

1. **产品目标 A**：成为作者本人愿意长期、持续使用的本地金融研究工作台。
2. **阶段验收 B**：形成腾讯投研 Agent 产品经理面试中可在 3–5 分钟展示的完整 Demo。
3. **远期目标 C**：在产品价值和代码归属稳定后，再评估公开发布或开源。

## 产品北极星

用户重新进入一个公司项目时，应能快速回答：

1. 当前相信什么？
2. 为什么相信？
3. 最近发生了什么变化？
4. 哪些原有判断需要重新检查？
5. Agent 本轮读取了什么、依据是什么、准备修改什么？

## 核心循环

```text
A 建立和逐步完善公司资料
  -> C 检查相较上次发生了什么变化
  -> 定位受影响的论点、风险和观察点
  -> B 围绕变化启动深度调查
  -> 形成长期状态更新提案
  -> 用户确认或拒绝
  -> D 输出阶段性报告、备忘录或研究结论
  -> 等待下一次变化
```

- C 是核心价值；
- B 是主要交互；
- A 是支撑能力；
- D 是结果输出。

## 当前架构方向

```text
                 Research Project Core
       +----------------------------------+
       | 公司项目、资料索引、覆盖度       |
       | 论点、证据、事件、观察点         |
       | 变化检测、证据门槛、更新提案     |
       | 文件协议、本地状态、审计历史     |
       +----------------------------------+
                  ^                 ^
                  | MCP / Skill     | Local API
                  |                 |
        Codex 原生工作界面       自建金融前端
        深度调查与长程执行       变化收件箱与专业视图
                  |
                  v
           Codex app-server
     线程、目标、队列、工具、沙箱、多 Agent
```

第一阶段优先使用 Codex Skills、MCP 和 `app-server` 验证产品价值。只有形成明确、可复现且扩展层无法解决的能力缺口后，才考虑修改或 Fork Codex Core。

## 首个研究项目

第一版以 NVDA 单家公司项目为原子研究单元。

- 公司官方披露是一手事实源；
- 产业链和客户变化体现差异化研究价值；
- 财务与市场指标作为每次研究的基础数据层；
- 多个公司项目未来可连接为行业/产业链视图；
- 多个公司项目未来可聚合为投资组合视图。

## 信任原则

- 事实、外部证据、Agent 推断和用户判断必须分层；
- 每条关键事实应能回到原始文件和具体位置；
- 新数据必须有来源、观察时间和适用对象；
- 高影响产业链信息优先要求一手来源；
- 缺少一手来源时，至少需要两个相互独立的来源，并保留“外部验证”标签；
- 转载同一上游消息的多个页面不能算多个独立来源；
- 客观事实、文件索引和覆盖状态可以自动更新；
- 投资论点、置信度、风险和证伪状态必须由用户确认；
- 与当前论点、风险、催化剂、证伪条件或待解决问题无关的信息只进入资料库，不进入重要变化收件箱。

## 文档索引

- `docs/discovery/2026-08-29-product-discovery.md`：完整的产品问题、追问、回答与推导。
- `docs/discovery/2026-08-29-design-questionnaire-decisions.md`：40 项设计问卷及最终选择。
- `docs/design/2026-08-29-v0.1-product-design.md`：已确认的 v0.1 产品设计。
- `docs/design/2026-08-29-research-project-protocol.md`：NVDA 公司研究目录、对象模型、版本与写权限。
- `docs/design/2026-08-29-trust-change-evals.md`：来源门槛、变化检测、审批和 Evals。
- `docs/architecture/2026-08-29-source-assessment.md`：Codex 与 Antlyst 源码能力对照及可迁移边界。
- `docs/architecture/2026-08-29-v0.1-system-architecture.md`：Codex、MCP、Research Core、SQLite 和双前端边界。
- `docs/decisions/0001-codex-extension-first.md`：先扩展、后决定是否 Fork Codex Core 的架构决策。
- `docs/decisions/0002-local-files-source-of-truth.md`：本地文件与 SQLite 的事实源边界。
- `docs/decisions/0003-trust-and-write-boundaries.md`：自动写事实、人工确认判断的信任边界。
- `docs/decisions/0004-local-first-dual-interface.md`：本地单用户和双入口架构。
- `docs/decisions/0005-b-first-bounded-agent-scanner.md`：规则优先、受限 Agent assessment 的 scanner 架构。
- `docs/decisions/0006-parser-first-context-isolation.md`：文档解析前置与主研究 Agent 上下文隔离。
- `docs/plans/2026-08-29-codex-native-nvda-mvp.md`：第一阶段 Codex 原生 NVDA MVP 实施计划。
- `docs/plans/2026-08-30-real-nvda-dogfood-design.md`：Phase 1.5 真实 Source Pack dogfood 设计。
- `docs/plans/2026-08-30-real-nvda-dogfood.md`：Phase 1.5 parser-first 实施计划。
- `docs/plans/README.md`：实施计划索引与 Phase 2 入口条件。
- `docs/guides/codex-setup.md`：Codex、CLI 和本地 MCP 设置。
- `docs/guides/nvda-dogfood.md`：NVDA reference case 的 dogfood 记录协议。
- `docs/verification/phase-1.5-gate.md`：离线通过项与真实 live replay pending 清单。
- `docs/guides/troubleshooting.md`：本地运行、索引和信任边界排查。

## 项目边界

- 不复制 Antlyst 团队私有前端、公司后端、连接器、配置或无法确认归属的代码；
- 只迁移能够证明由作者独立完成且允许带走的实现；
- 无法确认归属的方案只作为需求和经验输入，在本项目中重新设计；
- Codex 相关使用遵循其 Apache 2.0 许可证及 NOTICE 要求；
- 第一阶段为本地单用户产品，不建设云端多用户后端。

## Initial Baseline 审批

首次激活完整的 draft Claim 集合必须使用显式审批入口。CLI 只接受文件形式的严格 JSON，不接受 shell inline JSON：

```powershell
corepack pnpm research baseline approve-initial <project> <candidate-id> `
  --reviewer <reviewer-id> `
  --reason <review-reason> `
  --expected-candidate-hash <sha256> `
  --claims-file <claim-approvals.json>
```

`claim-approvals.json` 的唯一顶层字段是 `claimApprovals`；每项必须且只能包含 `claimId`、`expectedVersion`、`expectedClaimHash` 和 `expectedEvidenceStrength`。命令会原子激活完整 Claim 集合、保持证据强度不变、接受绑定的 Baseline，并仅返回版本、数量及审计指针。

MCP 对应工具为 `research_initial_baseline_approve`，使用相同的严格审批字段和有界结果。重复提交完全相同的请求是幂等的。

旧的 `research_baseline_promote` 仍保留，但只适用于完整 Claim 快照已经非 draft 且 candidate 仍 fresh 的情况；它不会执行首次 Claim 激活。

## 本地 Review Console

本地 Review Console 已完成 React/Vite 界面、受保护的 HTTP 适配层和 Chromium E2E。生产模式由 local API 同源托管 `apps/finance-ui/dist`；启动时必须明确选择一个项目目录，该绝对目录会固定到当前 server 进程，HTTP 请求不能切换或传入其他 `projectRoot`：

```powershell
corepack pnpm research ui <project-root> --port 43123
```

也可使用 `corepack pnpm research:ui <project-root> --port 43123`。启动成功只输出 `127.0.0.1` URL，不输出 session token。按 `Ctrl+C` 停止；server 会关闭监听器。端口 `0` 仅供自动化测试选择临时端口，实际启动端口必须在 `1024..65535`。

安全边界：

- 只监听 IPv4 `127.0.0.1`，不监听 `0.0.0.0`、LAN 或 IPv6；
- 启动时严格解析项目 manifest，之后所有 route 都只访问这个固定项目；
- 每个进程生成一个仅驻留内存的 256-bit session token，经同源、`no-store`、禁止嵌入的 HTML meta 交付，不进入 URL、项目文件、JSON 响应或日志；
- mutation 同时要求 exact loopback `Host`、exact same-origin `Origin`、允许的 `Sec-Fetch-Site`、session header、`application/json` 和不超过 256 KiB 的严格 body；
- 不开放 CORS 或跨域 `OPTIONS`；stale、domain rejection、integrity/recovery 使用固定有界错误，不回显 parser/source 原文；
- review、Fact promotion 和 initial Baseline approval 均调用现有 domain service，不允许浏览器直接写研究文件。
- mutation 文件路径逐级拒绝 symlink、junction 和 reparse redirect；Fact 已落盘但 candidate state 尚未提交时，重试会核对精确 Fact 后 recover-forward，不会重复写入。
- Candidate state、manifest 与 review projection 通过 content-addressed transaction journal recover-forward；Initial Baseline 的 HTTP recovery 只有在 matching prepared journal 及完整项目只读预检同时通过后才获授权。

当前 API surface：`GET /api/project`、`/api/candidates`、`/api/candidates/:id`、`/api/baseline-candidate`、`/api/audit/recent`，以及对应的 candidate review/promote 与 initial Baseline approval POST route。

构建、启动、停止、错误处理和浏览器验收详见 `docs/guides/review-console.md`；自动化与真实 NVDA 只读证据详见 `docs/verification/review-console-gate.md`。真实 update / Change / Proposal live replay 仍未完成。
