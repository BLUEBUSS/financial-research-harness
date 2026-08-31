# Phase 1.5 Gate

状态：离线 Steps 1–3 与 live-source calibration code 已通过；真实目录 rerun/live replay 仍 pending，不代表 Phase 1.5 完成。

## Offline passed

- Source Pack 使用五个固定 source IDs 的 synthetic bytes，未访问真实 URL。
- originals 通过 SHA-256 content-addressed downloader 与 lock 保存。
- NVIDIA HTML 同时经过 HTML 与 Inline XBRL parser；Microsoft 普通 HTML 的 XBRL coverage 为 0；TSMC PDF 通过注入 loader。
- ParsedArtifacts 写入带 manifest/hash 的 ArtifactStore，保留 source hash、source class、parser identity 和 locator。
- FactCandidates 由 extraction profile 生成，并由 `offline_fixture_reviewer` 明确 review。
- accepted/modified/rejected/deferred 状态均被覆盖；至少 8 个 reviewed Facts 通过 FactGate 后才构建 baseline candidate。
- baseline 与 update 均需显式 review/promote；accepted baseline pointer 通过既有 promote 流程更新。
- update 进入 bounded prepare/scanner，Proposal 通过现有 ProposalStore review 后生成新 baseline pointer。
- checkpoint、original、artifact、context summary 均有 fail-closed 或隔离测试；原文 sentinel 不进入 Agent-facing summary/context。
- candidate-quality metrics 输出显式 numerator/denominator，零分母不伪造比例。
- calibration 已切换到 `xbrl-v2` context semantics、consolidated scope 和 bounded diagnostics；这不等于真实目录已 rerun 或已生成 8–12 条候选。

示例：synthetic fixture replay 的 parser coverage `9/9`、locator resolution `20/20`，仅用于验证计算与 provenance wiring，不代表真实来源 accuracy 或统计显著性。

## Live pending

- 在用户选择的外部目录执行真实五-source download，并确认本机 `FRH_SEC_USER_AGENT`；值不得写入仓库或输出。
- 人工 review 8–12 条 baseline FactCandidates，记录 accept/modify/reject/defer 理由。
- 显式 promote baseline，执行 update、Proposal review 和新 baseline recovery。
- 在 fresh Codex task 验证恢复，并记录三次 dogfood session。
- 复核真实来源变化、解析覆盖、locator、Facts、Changes 和 Proposal 质量。

Live replay 是产品验收动作，不是离线回归测试。除非完成上述清单，否则不得把 Phase 1.5 或 real dogfood 描述为 complete。

## Calibration migration order

1. 确认正式目录当前仅有零候选、零 Facts、无 accepted baseline 的 derived checkpoint。
2. 使用 `research dogfood reset <project> --window baseline --reason <reason>` 归档 legacy v1 checkpoint；不删除 originals、source lock、metadata 或旧 artifacts。
3. 使用 `xbrl-v2` 与新的 extraction profile hash 重新运行；旧 v1 artifacts 只读保留。
4. 检查 bounded diagnostics 的 full path/hash，再人工 review 8–12 条候选；不得自动 promote。
