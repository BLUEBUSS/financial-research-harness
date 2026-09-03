# NVDA Dogfood Protocol

NVDA 是第一套 reference case，不改变 Research Project Protocol 的 company-generic 边界。真实使用时，每次会话记录一份 Markdown 日志，放在项目的 `reports/memos/` 或用户指定的私有位置。

## 每次会话记录

```md
# Dogfood Session

- Date:
- Project:
- Research question:
- Baseline id:
- Selected context pointers:
- Excluded context and reasons:
- Useful changes:
- Missed changes:
- False positives:
- Citation errors:
- Accepted proposals:
- Modified proposals:
- Rejected proposals:
- Deferred proposals:
- Time to restore useful context:
- User notes:
```

## 操作顺序

1. 先读取 `research_project_status`；
2. 明确问题，再调用 bounded context；
3. 检查 source class、时间、locator 和冲突；
4. 扫描相较最近 accepted baseline 的变化；
5. 只围绕重要变化启动深度调查；
6. 对长期 Claim 只创建 Proposal；
7. 记录用户接受、修改、拒绝或暂缓及原因；
8. 重建 SQLite，确认项目仍能恢复。

## 离线回归命令

离线测试使用 synthetic source bytes、注入 fetcher/PDF loader 和 temp project root：

```powershell
corepack pnpm test
corepack pnpm typecheck
corepack pnpm build
```

离线流程会停在 candidate review。至少 8 条 Facts 通过 review/promote 后，先生成绑定 Claims、Facts、Relationships 与 Watchpoints 内容 hash 的 Baseline candidate；首次激活 draft Claims 必须再使用完整的 Claim approvals 文件执行 `baseline approve-initial`。该步骤会保持证据强度不变，并原子写入 accepted pointer。

## 未来真实回放

真实回放只能使用用户选择的外部目录，例如 `C:\Users\Administrator\Research\NVDA`，不得把该路径写入 runtime。运行前只在本机设置 `FRH_SEC_USER_AGENT`；其值绝不写入项目、日志或响应。

```powershell
corepack pnpm research dogfood init <project-root> --case nvda
corepack pnpm research dogfood run <project-root> --window baseline
corepack pnpm research candidate list <project-root> --status pending_review
corepack pnpm research candidate review <project-root> <candidate-id> --action accept --reviewer <id> --reason <reason> --expected-version <n> --expected-hash <hash>
corepack pnpm research candidate promote <project-root> <candidate-id>
corepack pnpm research baseline approve-initial <project-root> <baseline-candidate-id> --reviewer <id> --reason <reason> --expected-candidate-hash <sha256> --claims-file <claim-approvals.json>
corepack pnpm research dogfood run <project-root> --window update
corepack pnpm research dogfood status <project-root>
corepack pnpm research dogfood reset <project-root> --window baseline --reason "recalibrate parser contract"
```

`claim-approvals.json` 必须覆盖 candidate 绑定的完整 Claim 集合，并为每条 Claim 提供 `claimId`、`expectedVersion`、`expectedClaimHash` 与 `expectedEvidenceStrength`。旧的 `baseline promote` 只适用于 Claim 已经不是 draft 的 fresh candidate；它不会激活 draft Claim，不能替代首次 `approve-initial`。

人工门槛：baseline review 8–12 条；首次 Baseline 必须完整审批并显式接受；update Facts/Changes/Proposals 必须逐步 review；fresh task 必须恢复同一 accepted baseline；每次回放保存 session log，目标是三次记录而非自动宣称完成。

## Calibration reset 与版本迁移

reset 只归档 derived checkpoint，不删除 originals、source lock、metadata 或旧 parser artifacts。legacy `xbrl-v1` checkpoint/artifacts 保留为只读审计材料；新的 live run 使用 `xbrl-v2` 和新的 profile hash。存在候选、review event、promoted Fact 或 accepted baseline 时默认拒绝 reset。

## Session log checklist

除下方模板外，记录 source pack/profile/parser hashes、candidate quality numerator/denominator、失败 diagnostics 和下一步人工动作。

Calibration 期间新的 XBRL parser 使用 `xbrl-v2`：context scope、dimensions、profile hash 和 source locator 必须一并记录。旧 `xbrl-v1` artifacts 不删除、不混入新 run；先 archive/reset derived checkpoint，再用新 profile hash 重跑。run/status 只展示 bounded diagnostics 的 counts、samples、full path/hash 和 next action，完整 diagnostics 留在项目内部供审计。

## Duplicate calibration 顺序

当真实 baseline 发现同一 source/context/value/unit/period 的重复 XBRL artifacts 时，先确认没有 review event、Fact 或 accepted baseline，再执行：

1. `research dogfood reset <project> --window baseline --reason "archive duplicate pending candidates" --archive-pending-candidates`；
2. 检查 `.research/candidates/archive/`、checkpoint archive、diagnostics full hash；
3. 复用 locked originals，以 `xbrl-v2` 和新 profile hash 重跑；
4. 预期得到约 10 条 NVIDIA consolidated Revenues/GrossProfit pending candidates；
5. 由用户逐条 review/promote Facts，构建 content-bound Baseline candidate，再提交完整 Claim approvals 执行 `baseline approve-initial`。

正式 NVDA reference project 已按上述路径完成 10 条 Facts 审核、两条 Claim 激活和 Initial Baseline 接受。它只证明历史 Baseline；真实 update、Change、Proposal 与三次 session workflow 仍为 pending。

## 启动与停止本地 Review Console

Review API 固定一个用户选择的公司项目，并只监听本机回环地址：

```powershell
corepack pnpm research ui <project-root> --port 43123
```

启动输出只有本地 URL；使用 `Ctrl+C` 停止。不要用反向代理将该端口暴露到 LAN 或公网，也不要把 HTML meta 中的临时 session token 复制到日志、URL 或项目文件。该 token 仅供同源 Review Console mutation 使用，server 重启后失效。

Review Console 已由 local API 同源托管 production build，提供 Overview、Candidate review/detail、Evidence Rail 与 Baseline confirmation。API 普通响应不会返回 source body、完整 parser artifact、环境变量或绝对项目路径。构建、启动、停止、错误处理和浏览器验收见 [`review-console.md`](review-console.md)。

## 评估重点

- Claim 级引用是否能回到原始文件和 locator；
- 变化方向与受影响 Claim 是否正确；
- 同源转载是否被错误计为独立来源；
- 无关信息是否进入 inbox；
- 冲突是否保持 `uncertain`；
- 拒绝 Proposal 后 active Claim 是否保持不变；
- 新线程是否能恢复同一 baseline 和上下文指针。
