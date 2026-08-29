# Troubleshooting

## `pnpm` 找不到 package.json

确认命令运行在 Financial Research Harness checkout 根目录，并检查 `package.json` 是否存在：

```powershell
Get-Location
Get-Content package.json
```

## SQLite native module 错误

`better-sqlite3` 需要允许依赖构建脚本。先查看 pnpm 输出中的 ignored build scripts，再在明确理解依赖来源后执行对应的 pnpm build approval。不要把本地数据库复制进 source tree。

## `scan` 提示没有 accepted baseline

先初始化项目，导入并审核基础资料，生成并确认 baseline；扫描不会把候选状态自动当成用户确认状态。

## Source 被覆盖或重复

导入使用内容 SHA-256 和 document id。相同字节应复用原 document；变更字节应生成新 document 目录。检查 `extracted/documents/<document-id>/metadata.json` 与 `contentHash`。

## Change 没有进入 inbox

检查是否关联 active Claim、Risk、Watchpoint、关键关系或资料缺口。孤立价格/市场波动默认不构成 material change；扫描 diagnostics 会保留排除原因。

## Claim 意外改变

确认是否通过 Proposal review。直接写 `research/claims/` 不属于允许的长期状态更新路径；拒绝或暂缓应保持原 Claim。

## 重建索引

可以删除 `.research/index.sqlite` 后运行：

```powershell
corepack pnpm research index rebuild C:\path\to\company-project
```

如果重建结果不完整，优先检查原始 source metadata、extracted facts 和研究 Markdown，而不是手工编辑 SQLite。
