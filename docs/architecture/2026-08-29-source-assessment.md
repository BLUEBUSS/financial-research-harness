# Codex 与 Antlyst 源码能力评估

> 日期：2026-08-29
>
> 状态：当前本地源码快照判断，后续应随上游版本重新核验。

## 1. 评估目的

回答三个问题：

1. 哪些通用 Harness 能力应直接复用 Codex，而不是重新实现？
2. Antlyst 中哪些产品经验值得保留？
3. 如何形成归属清晰、可以独立维护的新项目？

## 2. Codex 本地源码判断

检查快照：本地 `main`，2026-08-27 提交附近。

### 2.1 可直接复用的通用能力

- Rust Agent Core；
- 本地文件和 Shell 执行；
- 沙箱与审批；
- 线程生命周期；
- 长程 goal 与 turn queue；
- 多 Agent；
- Skills；
- MCP、插件和动态工具；
- Project roots 与 thread 关联；
- app-server JSON-RPC；
- 本地 rollout、SQLite thread/project metadata；
- TUI 和 Codex 原生工作界面。

### 2.2 Project 的实际语义

Codex Project 当前核心字段是：

```text
id
name
roots[]
metadata
position
createdAt
updatedAt
```

它是工作目录和线程的组织容器，不是金融研究语义模型。它不知道财报覆盖、论点、证据、产业链关系、事件影响或用户确认状态。

### 2.3 前端边界

开源仓库没有 Codex Desktop 的 React/TSX 前端源码。Windows `codex app` 负责检测已安装应用并通过 `codex://` deep link 打开，未安装时进入 Microsoft Store 安装路径。

因此，自建金融前端应通过 `app-server` 协议连接 Codex，而不是以修改 Codex Desktop 页面为前提。

## 3. Antlyst 当前能力判断

检查快照：`C:\ANTLYST-BLUEBUSS\active\ANTLYST` 及相关功能工作树，2026-08-29 只读核验。

### 3.1 值得参考的能力与经验

- 金融数据工具和领域路由；
- instrument identity 与现金资产/衍生品隔离；
- 数据质量、coverage 和 partial 语义；
- provenance 与来源展示；
- K 线结构化产物和前端渲染；
- research workspace 的 manifest、有限上下文和提案确认思想；
- 工具调用、成本和研究质量 Evals；
- React 文件工作区与 Agent 面板交互经验。

### 3.2 当前工作区限制

Antlyst `WorkareaFileService` 将文件固定在 OpenClaw stateDir 下的 `workspace-{agentId}/workarea`，并设置 1GB 工作区上限。它并非 Codex 式任意本地目录 Project。

### 3.3 尚未形成的差异化核心

当前真实注册的是 `research_workspace`，能够：

- 初始化 `research.json` 和 Markdown 账本模板；
- 只读取 manifest 声明的有限上下文；
- 生成待确认更新提案；
- 避免 Agent 静默覆盖长期研究状态。

但结构化 Investment Thesis Core、claim/evidence 状态机、变化识别和专业变化收件箱仍需要在新项目中正式设计和实现。

## 4. 路线比较

| 路线 | 优点 | 主要风险 | 判断 |
| --- | --- | --- | --- |
| 立即 Fork Codex Core | 最大控制力、技术深度高 | Rust 与上游维护成本高，容易先造 Harness 后找价值 | 暂不采用 |
| 只做 Codex Skills/MCP | 最快验证、无需前端后端 | 专业对象和可信度展示弱 | 第一阶段采用 |
| Research Core + Codex + 自建前端 | 领域价值独立、双入口、可替换 Harness | 需要设计清晰协议和本地 API | 长期推荐 |
| 继续扩建 Antlyst Pro | 已有 React 前端和金融零件 | 重复 Codex 能力、公司后端依赖、归属模糊 | 不作为独立项目主体 |

## 5. 迁移与重新实现边界

### 5.1 可作为需求和架构输入

- instrument identity；
- 数据质量和 partial 语义；
- 来源追踪；
- 有限上下文；
- 提案确认；
- K 线和结构化金融产物；
- 研究 Evals。

### 5.2 需要产权核验后才能迁移代码

- 作者本人独立完成的工具、测试和领域模块；
- 明确允许带走或公开的个人贡献；
- 许可证允许复用的上游开源实现。

### 5.3 不迁移

- 团队私有前端；
- 公司部署后端；
- 私有连接器、配置、密钥和数据；
- 其他成员实现；
- 无法明确证明贡献归属的代码。

无法确认归属的能力应依据公开需求重新设计，避免形成新的职责争议。

## 6. 推荐架构护栏

1. Research Project Core 不 import Codex Core 或 OpenClaw SDK；
2. Codex 通过 Skill/MCP adapter 使用领域核心；
3. 自建前端通过稳定的本地 API 读取领域状态；
4. 原始研究文件是可迁移的事实载体；
5. SQLite 只用于索引、关系、状态和查询加速，不取代用户可见文件；
6. 无明确缺口证据，不修改 Codex Core；
7. 所有迁移代码建立来源、许可证、作者和重写状态台账。

