# Codex 本地设置

## 前置条件

- Windows 本地目录；
- Node.js 22 或更高版本；
- Corepack 可用，pnpm 版本固定为 10.23.0；
- Codex 可运行本地 stdio MCP。

检查版本：

```powershell
node --version
corepack pnpm --version
```

## 创建项目

CLI 接受任意公司标识，不内置特定公司规则：

```powershell
corepack pnpm research init C:\path\to\company-project --symbol SYMBOL
corepack pnpm research status C:\path\to\company-project
```

## 配置一个本地 MCP

在 Codex 的 MCP 配置中加入等价配置，并把路径替换为本项目 checkout：

```json
{
  "mcpServers": {
    "research-core": {
      "command": "corepack",
      "args": ["pnpm", "--dir", "C:\\path\\to\\financial-research-harness", "mcp:start"]
    }
  }
}
```

MCP server 使用 stdio，不向 stdout 写日志；日志只写 stderr。它提供一个 company-generic `research_*` 工具集合。

## 常用操作

```powershell
corepack pnpm research import C:\path\to\company-project C:\path\to\source.pdf --class primary
corepack pnpm research index rebuild C:\path\to\company-project
corepack pnpm research scan C:\path\to\company-project --run-id run_manual_001
corepack pnpm test
corepack pnpm typecheck
```

`scan` 需要项目中已有用户确认的 baseline。Proposal 通过 `research_proposal_review` 或对应领域 API 处理，不能直接覆盖 active Claim。

## 文件与重建

- `sources/`：原始资料，追加导入，不覆盖；
- `research/`：用户可读的长期状态；
- `extracted/`：解析 metadata 与 facts；
- `changes/`：扫描结果、收件箱和 diagnostics；
- `proposals/`：待确认及处理后的更新提案；
- `.research/index.sqlite`：可删除、可由本地文件重建的索引。

项目目录不保存凭据。不要把 token、私钥或本地密钥文件复制到项目中。
