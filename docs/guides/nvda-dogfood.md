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

## 评估重点

- Claim 级引用是否能回到原始文件和 locator；
- 变化方向与受影响 Claim 是否正确；
- 同源转载是否被错误计为独立来源；
- 无关信息是否进入 inbox；
- 冲突是否保持 `uncertain`；
- 拒绝 Proposal 后 active Claim 是否保持不变；
- 新线程是否能恢复同一 baseline 和上下文指针。
