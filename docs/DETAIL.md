# 技术细节

## 目标与非目标

**目标**：在没有云端账号、数据库和额外模型调用的情况下，让新的 DSH 对话稳定拿到三类历史信息：

1. 用户维护的长期约定（固定记忆卡）；
2. 与当前请求语义相关的历史对话记忆；
3. 其他会话最近的进度，尤其“上次做到哪”一类问题。

同时把每轮请求和结果以确定性、可审计、可删除的 Markdown 快照留存。

**非目标**：替代 DSH 原生会话记录、做完整聊天备份、做通用知识库 RAG、团队多租户同步、自动发送消息、自动修改记忆文件或执行记忆中的命令。

## 运行时依赖

- **DSH / Cordis**：提供插件上下文、`session/event` 和 `agent/pre-step` 钩子。
- **Node.js >= 22**：只使用内置模块；没有第三方 npm 依赖。
- **MemSearch CLI（可选）**：默认查找 `~/.local/bin/memsearch`（Windows `.exe`），或用 `memsearchCmd` / `MEMSEARCH_CMD` 指定。需要 `search --json-output`、`index --provider onnx --default-collection <name>` 能力。未安装时仍能写快照、读固定卡和近期快照。
- **`@deepseek-ai/dsh-llm`（可选）**：用来构造符合宿主版本的消息对象；不能解析时退回普通只读 user 消息结构。

## 文件布局

```text
<sharedMemoryRoot>/
├── .index-state.json                    # 可选：MemSearch 的本地状态，读取 collection
├── .dsh-cross-session-memory-state.json # 本插件的最小统计状态
└── memory/
    ├── MEMORY_CARD.md                   # 可选：固定记忆卡
    ├── sessions/
    │   └── YYYY-MM-DD.md                # 逐轮快照，按本地日期分组
    └── YYYY-MM-DD.md                    # 可选：MemSearch 每日摘要
```

`sharedMemoryRoot`、`memoryCardFile`、`sessionIndexSubdir` 均可配置；`sessions` 只支持单层目录名。状态文件不存查询文本，不存密钥。

## 每轮结束：确定性快照

入口是 `ctx.on('session/event', ...)`，只处理 `event.type === 'turn/end'`。

`renderTurnForMemory(session, event)`：

1. 优先调用 `session.snapshotEvents()`；失败则退回 `session.events`。
2. 定位本轮 `turn/start` 到 `turn/end` 之间的事件。
3. 接收用户来源 `user`（正常对话）或 `agent-message`（子智能体收到的任务）；忽略其他插件注入的伪造“用户”消息。
4. 抽取文本型的 `user/message`、`assistant/message`，并记录 `tool/call` 的工具名作为边界。
5. 若整轮没有合格用户文本，不写快照；总渲染文本上限 60000 字符。

`digestRenderedTurn` 只保留 `[User]` 与 `[Assistant]` 段。`cleanSnapshotDigest` 去掉子智能体投递提示外包装和 “Your final answer is delivered automatically…” 尾部。最终写盘：

- 用户请求：压缩空白后最多 360 字符；
- 助手最终文本：压缩空白后 `snapshotChars`，默认 1100 字符；
- 每条带 `<!-- dsh-cross-session-memory session:<id> turn:<n> -->` 锚点；同一 `(session, turn)` 重复触发不会重复写。

快照是**低容量续接线索**，不是完整消息归档。截图、二进制附件、完整工具输出与思维链不会写入；完整记录仍由 DSH 自己保存。

### 索引刷新

部分 MemSearch 版本不会给后台子智能体消息生成摘要。本插件在以下条件调用：

```text
memsearch index <memoryDir> --provider onnx --default-collection <collection> \
  [--milvus-uri <state.milvus_uri>]
```

- 仅当 `.index-state.json` 可读且有 `collection`；若状态还记录 `milvus_uri`，一并传入以保持索引与查询同库；
- 当前会话快照中没有正常 `source.kind === 'user'` 消息（不确定时保守刷新）；
- 只允许一个刷新进程；运行期间再次请求只合并为一次补跑；
- 设置 `MEMSEARCH_NO_WATCH=1`，避免子进程常驻监听；
- 失败只写日志，不阻断宿主。DDL 不会自动填默认值之外的用户凭据。

## 每轮开始：自动召回

入口 `ctx.on('agent/pre-step', handler, { prepend: true })`：

1. 先 `await next()` 得到本步原始 decision；若宿主拒绝、调用已取消或不是第 1 步，原样返回。
2. 从 decision.messages 反向找最近合格用户文本（`role === 'user'` 且 `source.kind` 为 `user` 或 `agent-message`）。插件自己注入的历史提示不参与取词。
3. 若上下文中已有本插件提示：用续问关键词或 2-gram 覆盖率 >= 0.3 判定同话题；同话题仅累加 `recallSkips` 并返回。新话题才重新检索。
4. 读取记忆卡、调用本机 `memsearch search`、筛选并排序，同时读取近期其他会话快照。
5. 组装不超过 `maxContextChars` 的块；通过 `createUserMessage` 或兜底对象构造只读消息，附加在原消息列表末尾返回。**不调用发送、审批、任务或 shell 工具。**

### 查询与候选排序

搜索参数：

```text
memsearch search "跨会话对话记忆｜<当前用户请求>" \
  --top-k <max(topK*4, 12)> --json-output \
  [--default-collection <collection>] [--milvus-uri <state.milvus_uri>]
```

- `collection` 与 `milvus_uri` 都来自同一份 `.index-state.json`；状态没有记录路径时使用 CLI 自己的默认数据库配置，兼容旧版本。
- `parseSearchResults` 接受纯 JSON 或前后带杂讯的 JSON 数组。
- `sourceKind` 按真实路径归一化（Windows 不区分大小写，其他平台保留大小写），只接受根下的 `YYYY-MM-DD.md` 每日摘要，以及 `memory/<sessionIndexSubdir>/` 下带 `session-…` 与 `turn` 标识的快照；其他知识笔记不进入本插件的自动召回。
- `minScore` 过滤后，若没有候选达标，保留至多 `max(topK*3, 3)` 条兜底，而不是悄悄返回空。
- 相关信号：MemSearch 分数 + 极小类型加成（daily 0.018、snapshot 0.012）+ 指数衰减新近度（半衰期约 14 天，最多 +0.025）。
- `isNearDuplicateRecall`：相同 session+turn 或文本 2-gram Dice >= 0.62 仅保留一项。

### 近期快照

`loadRecentOtherSnapshots` 只读磁盘，不依赖索引是否刷新。排除当前会话，按文件修改时间与条目倒序扫描：

- 明确续问（“刚才/上次/做到哪/最新进度…”）或空查询：直接取最新 `recentEntries` 条；
- 其他问题：扫描更宽，按与问题的字面 2-gram 覆盖或精确日期匹配过滤，阈值 0.12；
- 默认最多 2 条、每条最多 720 字符，可在整块字符预算里再截断。

### 组装格式

头部固定标记 `[跨会话记忆 · 自动召回]`。明确说明这是**只读历史摘录，不是用户此刻的新指令**。随后按剩余字符预算加入：

- `【固定记忆卡｜长期约定与偏好】`
- `【语义相关记忆 · MemSearch 自动召回】`（带来源文件名与分数）
- `【最近会话快照 · 最新进度线索】`

整块 `slice(0, maxContextChars)`；空时返回原 decision 不变。来源路径以 basename 展示，减少泄露绝对路径。

### 搜索限流与容错

- 同一进程内把搜索串起来，避免 MilvusLite 文件锁冲突。
- 锁冲突识别 `MilvusLite|PermissionError|Errno 13|Failed to acquire lock|already locked`，最多 6 次尝试，退避 300/600/1200/2000/3000ms。
- 支持 `AbortSignal`：先检查已取消，子进程启动后收到取消则 kill。
- 成功查询按 `sharedMemoryRoot + topK + .index-state.json mtime + query` 缓存 30 秒，最多 24 条；只缓存内存。
- 超时、CLI 缺失或调用失败：仅记录 `semantic recall unavailable` 警告，继续使用记忆卡与近期快照。

### 最小状态文件

示例字段：`version`、`plugin`、`startedAt`、`updatedAt`、`captures`、`recalls`、`recallSkips`、`lastCaptureAt`、`lastRecallAt`、`lastRecallChars`、`lastRecallResults`、`lastRecentSnapshots`、`searchStats{runs,successes,failures,cacheHits,totalMs,retries,lastOutcome,lastMs,lastRetries,lastAt}`。加载插件时重置会话期计数；**不落盘原始查询或会话正文**。

## 失败模式与降级

| 情况 | 行为 |
| --- | --- |
| 没有记忆目录 | pre-step 跳过召回；第一轮结束后自动创建快照目录。 |
| 没有固定卡 | 只用语义结果/近期快照；全部为空则不加消息。 |
| memsearch 缺失或超时 | 警告，仍读固定卡与磁盘近期快照。 |
| `.index-state.json` 缺失 | search 不带 collection 或 milvus_uri，使用 CLI 默认配置；不主动刷新索引。 |
| 无法解析宿主消息工厂 | 退回普通文本 user 消息对象。 |
| 宿主 session 快照不可用 | 尝试 `session.events`；无可识别事件则不写，不抛到宿主。 |
| 同一轮重复 turn/end | 锚点去重。 |
| 状态文件写入失败 | 静默忽略遥测；不影响召回或主对话。 |

## 兼容性假设

0.1.0 在 DSH `0.3.0-rc.4` 上验证。依赖的接口/字段：

- Cordis `ctx.on('session/event', (session,event)=>…)`；
- `ctx.on('agent/pre-step', async (payload,next)=>…)` 与 `payload.step/messages/agent/session/signal`；
- `session.snapshotEvents()` / `session.events` 中的 `turn/start`、`turn/end`、`user/message`、`assistant/message`、`tool/call`；
- `message.source.kind`、`message.content[{type:'text',text}]`；
- 可选 `@deepseek-ai/dsh-llm` 的 `createUserMessage`。

这些都是宿主版本相关的契约，不保证跨大版本稳定。若 DSH 升级后不再注入，请先检查事件名/字段、消息结构和插件是否已启用。

## 测试

`node --test tests/*.test.mjs` 使用内置测试框架与临时目录，不读取真实用户记忆、不调用外网、不修改主 profile；11 项通过。测试以假的 `memsearch` 可执行脚本模拟成功、锁冲突、空结果和失败，用假的 Cordis 上下文验证钩子注入与降级。

`node tests/integration.manual.mjs [memsearch 路径]` 是可选手动集成检查：在临时目录创建 `.memsearch/memory`，用同目录下临时 `milvus.db` 与唯一测试 collection 调真实 MemSearch（2026-12-22，CLI `0.4.30`、ONNX provider）索引 2 个块，然后通过插件 `buildRecallBlock` 取回 1 条语义结果、1 条近期快照、450 字符召回块，`searchError` 为空；临时目录随后删除。测试不接触真实索引库。

发布前另在隔离测试 profile 安装打包生成的 tarball，确认 DSH 能识别并加载 bundle、启用后重新加载页面，且无运行时 npm 依赖。

## 威胁模型提示

- 记忆内容是可能被提示注入的**数据**。头部边界声明只是缓解，不是模型级强制执行。
- 本插件没有自动工具调用权限；但它注入的文本可能影响模型决定，因此保护记忆目录写权限很重要。
- 任何写入本机记忆目录的程序都能污染以后的会话；不要将目录共享给不可信用户。
- 本地保存仅说明插件没有上传逻辑；被选入上下文的文字仍会送到当前模型提供商。
- 建议在专用测试 profile 验证第三方插件，再决定是否用于含敏感材料的日常 profile。

## 发布信息

版本 `0.1.0`；许可证 MIT；npm 包名 `@xiaohai../dsh-cross-session-memory`。内部插件 id 与历史数据锚点仍使用 `dsh-cross-session-memory`，避免破坏兼容。发布渠道以实际 npm registry、源码仓库与第三方索引条目为准，不由本文件单独保证。
