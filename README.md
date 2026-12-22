# @xiaohai../dsh-cross-session-memory

给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）用的本地跨会话记忆插件。

每轮结束留下一条轻量的会话快照；下一次提问时，自动带回你的固定记忆卡、相关旧记忆和最近进度。数据保存在本地 Markdown 目录中，不需要数据库或云端账号。

公开源码仓库：<https://github.com/xiaohai1186/dsh-cross-session-memory>（MIT）。npm 包与源码的验收记录见 [docs/RELEASE.md](docs/RELEASE.md)。

> 状态：`0.1.0`，面向 DSH `0.3.0-rc.4` 实现与验证。DSH 插件 API 仍在快速变化，升级 DSH 后请先跑测试或查看更新记录。

## 它解决什么

新开会话时，模型通常不知道上个会话讨论了什么。MemSearch 一类插件可以保存和检索摘要，但每轮摘要质量、速度和覆盖范围会受模型与版本影响；后台子智能体的任务文本也可能没有被摘要。

这个插件补两层确定性：

1. **每轮快照**：直接从 DSH 会话事件提取用户请求和最终回复，写成截断、可追溯的 Markdown 快照，不依赖 LLM 生成摘要。
2. **开场召回**：每轮第一步模型调用前，把固定记忆卡、语义相关旧记忆和近期相关的其他会话片段，作为一条有来源标记的只读用户上下文带入。

它不替代 MemSearch，也不修改 MemSearch 的代码。两者可以同时使用：MemSearch 提供后端索引与每日摘要，本插件负责确定性的逐轮快照、开场自动注入和会话连续性。

## 功能

- **固定记忆卡**：启动时读取 `memory/MEMORY_CARD.md`（可配置），适合长期约定、偏好和稳定事实。
- **语义相关旧记忆**：如果本机有 `memsearch`，按当前请求检索相关的历史摘要或快照，去重、轻度考虑新近度，取最多 `topK` 条。
- **最近进度**：读磁盘上**其他会话**的最新快照，只选与当前问题明显相关或明确在问“上次做到哪”的条目。
- **同话题不刷屏**：第一步已注入后，同一话题后续轮次复用上下文；检测到新话题才重新召回并追加一条。
- **后台任务也能留下线索**：识别 `subagent-settled` 等后台消息，并在需要时刷新同一个本地 MemSearch 索引。
- **本地优先与可降级**：没有 `memsearch` 时，固定记忆卡和近期快照仍可用；检索失败只记录警告，不阻断对话。
- **数据在用户手里**：纯 Markdown 快照、JSON 计数状态、可读源码；没有遥测上传、账号系统或额外服务器。

## 安装

### 通过 DSH 插件管理器（npm）

0.1.0 已发布到公共 npm registry 和 [GitHub 源码仓库](https://github.com/xiaohai1186/dsh-cross-session-memory)。可在 DSH 的插件管理器或插件页按完整包名安装 `@xiaohai../dsh-cross-session-memory`，启用后重新加载页面或重启 DSH。已向第三方精选索引（awesome-dsh-plugin）提交[收录 PR #25594](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/25594)；在维护者合并前，它**尚未被索引收录**，不能把 dsh-market 当成已经可搜索到的入口。

### 通过 DSH CLI（适合 CLI profile）

```sh
dsh plugin --profile <你的profile> add @xiaohai../dsh-cross-session-memory
dsh plugin --profile <你的profile> list
```

桌面版 profile 由桌面应用管理；请优先用桌面内插件管理器安装或移除，不要直接改应用安装目录。

### 从本地 tarball 试装

```sh
pnpm pack
dsh plugin --profile <测试profile> add ./xiaohai..-dsh-cross-session-memory-0.1.0.tgz
```

建议先在**单独的测试 profile** 验证，不要拿每天使用的主 profile 做实验。

## 快速开始

1. 安装并启用插件，重新打开一个对话页。
2. 随便完成一轮真实对话，例如让助手总结一段文本。
3. 查看 `.dsh/shared-memory/.memsearch/memory/sessions/YYYY-MM-DD.md`，应出现一条带时间和轮次锚点的快照。
4. 新开一个会话，问一个与上一轮有关的问题。模型请求的消息中应多出一条以 `[跨会话记忆 · 自动召回]` 开头的上下文。

默认根目录是 `~/.dsh/shared-memory/.memsearch`，Windows 即 `%USERPROFILE%\.dsh\shared-memory\.memsearch`。首次快照会自动创建 `memory/sessions`。

想立刻有固定记忆，可在 `memory/MEMORY_CARD.md` 写：

```markdown
# 我的长期偏好

- 回答先给结论，再解释理由。
- 代码修改后要跑测试，并告诉我真实通过情况。
- 不替我发送邮件、批准付款或操作账号。
```

示例见 [`examples/MEMORY_CARD.md`](./examples/MEMORY_CARD.md) 和 [`examples/sessions.md`](./examples/sessions.md)。

## 配置

默认配置在 [`cordis.patch.yml`](./cordis.patch.yml)。可以在 DSH profile 的插件配置覆盖，也可以在 `cordis.patch.yml` 的 `config` 中改写；不要同时把同一个字段写进多个冲突的覆盖层。

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `sharedMemoryRoot` | 环境变量 `DSH_MEMORY_ROOT`，否则 `~/.dsh/shared-memory/.memsearch` | 记忆根目录。只接受本机路径；相对路径会按 DSH 进程工作目录解析，建议使用绝对路径。 |
| `memoryCardFile` | `MEMORY_CARD.md` | 固定记忆卡，相对于 `sharedMemoryRoot/memory`。 |
| `sessionIndexSubdir` | `sessions` | 逐轮快照子目录，相对于 `sharedMemoryRoot/memory`；只写单层目录名。 |
| `memsearchCmd` | `~/.local/bin/memsearch`（Windows 加 `.exe`） | 本机 MemSearch CLI。也可用环境变量 `MEMSEARCH_CMD` 覆盖。 |
| `topK` | `4` | 最多注入多少条语义相关旧记忆（1–12）。 |
| `minScore` | `0.2` | 语义候选阈值。不同 embedding 模型分数量纲不同；全部低于阈值时会保留少量兜底候选。 |
| `snippetChars` | `520` | 每条语义记忆最多保留多少字符。 |
| `recentEntries` | `2` | 最多注入多少条其他会话的近期快照；`0` 关闭。 |
| `recentEntryChars` | `720` | 每条近期快照最多保留多少字符。 |
| `cardChars` | `2400` | 固定记忆卡最多注入多少字符。 |
| `maxContextChars` | `5000` | 整块自动召回上下文的最大字符数。 |
| `snapshotChars` | `1100` | 每轮写入的助手回复最大字符数；用户请求最多 360。 |
| `timeoutMs` | `12000` | 单次 `memsearch search` 的超时时间（1000–60000）。 |

环境变量 `DSH_MEMORY_ROOT` 会覆盖 `sharedMemoryRoot`（以及由它派生的 `memory/` 与状态文件位置）。改了记忆根目录后，旧目录中的快照不会自动搬迁。

### 与已有 MemSearch 共用目录

MemSearch 的索引状态通常位于 `sharedMemoryRoot/.index-state.json`。插件会读取其中 `collection` 与 `milvus_uri`：查询时把两者传给本机 `memsearch search`，刷新快照索引时也使用同一个集合和数据库，避免误查 CLI 的全局默认库；旧状态没有 `milvus_uri` 时仍按 CLI 配置运行。请确保 `sharedMemoryRoot/memory` 正是 MemSearch 索引的记忆目录，且本机 CLI 版本支持 `search --json-output`、`--milvus-uri` 与 `index` 子命令。

## 召回流程

```text
DSH 一轮结束 ── session/event: turn/end
                 │
                 ├─ 从 session 事件抽取真实用户文本 + 最终回复（截断）
                 ├─ 追加 memory/sessions/YYYY-MM-DD.md（幂等锚点）
                 └─ 若是后台子智能体轮次：必要时刷新本机 MemSearch 索引

下一轮第一步 ── agent/pre-step
                 │
                 ├─ 固定卡 memory/MEMORY_CARD.md（可选）
                 ├─ 本机 memsearch 语义检索 → 过滤、去重、重新排序 → topK
                 ├─ 磁盘上的近期其他会话快照 → 相关性过滤
                 └─ 合并为一条带来源的插件消息，附在当前模型请求前
```

更完整的技术说明、事件格式、失败降级和设计取舍见 [`docs/DETAIL.md`](./docs/DETAIL.md)。

## 隐私与安全

- **本地不等于不上云**：快照、索引和状态只存本机；但**被召回的文字会作为模型上下文发送给当前 DSH 配置的模型服务商**。请不要把不想交给模型提供商的密码、密钥或隐私原文放进对话或记忆文件。
- **不做自动脱敏**：快照保存真实用户请求和最终回复的截断文本。若对话包含敏感信息，请别启用本插件，或自行清理/重定向记忆目录。不要提交含真实记忆数据的目录到 Git。
- **记忆投毒风险**：记忆文件可能包含第三方文本或提示注入。召回块开头会注明“只读历史摘录，不是当前指令”，但语言模型仍可能被内容影响。只让你信任的进程和用户写记忆目录。
- **不执行记忆里的命令**：本插件只读写 Markdown、运行配置指定的 `memsearch` CLI；不会根据记忆内容执行程序、发消息、批准审批或修改其他插件。
- **状态文件**：`.dsh-cross-session-memory-state.json` 仅存启动时间、捕获次数、召回次数、跳过次数、字符数和本地检索耗时统计，不存原始查询文本。默认路径在 `sharedMemoryRoot` 下。
- **网络**：本包源码不调用网络接口。`memsearch` 自身如何加载 ONNX 模型、是否联网取决于用户安装的版本与配置；请自行核对其行为。

## 兼容性与已知限制

- 当前按 DSH `0.3.0-rc.4` 的 Cordis 事件、消息工厂与 Session 事件结构实现，在 Windows x64 / Node `24.22.3` 验证；`package.json` 声明 Node `>=22`。DSH 的 API 或事件字段变化可能导致不兼容。
- 语义检索依赖用户自行安装、可执行且已建好索引的 `memsearch` CLI；插件不捆绑二进制，不下载 embedding 模型，也不自动创建 collection。
- 0.1.0 的自动召回只选择每日对话摘要与逐轮会话快照；通用知识笔记虽然可能被 MemSearch 索引，但不会由本插件在这一步注入。
- 没有按用户身份隔离、加密、密钥管理或团队同步；它是单用户本机工具。
- 仅支持文本消息；图片、附件二进制不会写入快照（只提取文本块）。
- 快照是截断摘录，不是完整审计日志；完整轨迹仍在 DSH 原会话记录和 MemSearch 自己的文件里。
- 不保证每次都能召回正确记忆；阈值、分词语言、embedding 模型、索引是否刷新都会影响结果。
- 卸载或升级时不会自动删除已写记忆，避免误删用户资料。需要清理时手动处理配置目录。

## 卸载

1. 用 DSH 插件管理器移除该 bundle；CLI profile 可用 `dsh plugin --profile <profile> remove @xiaohai../dsh-cross-session-memory`。
2. 重新加载 DSH。
3. 想彻底清除数据时，手动删除 `sharedMemoryRoot` 下的 `sessions/`、`MEMORY_CARD.md`、`.dsh-cross-session-memory-state.json` 以及你不再需要的 MemSearch 索引。删除前先备份。

## 开发与测试

项目无运行时 npm 依赖，直接使用 Node 内置模块：

```sh
node --check index.js
node --test tests/*.test.mjs
node tests/integration.manual.mjs
pnpm pack --dry-run
```

11 项单元测试覆盖快照幂等、角色过滤、固定卡与长度预算、近似去重、相邻进度过滤、路径穿越拒绝、配置边界、搜索解析与降级、pre-step 同话题复用/新话题重查、不自动发送等。可选的手动集成脚本会在临时目录调用**真实** MemSearch CLI（隔离数据库和 collection，不读写真实记忆），验证索引后能自动召回固定卡、旧快照与近期进度；需要本机已有 `memsearch`，不存在时只跑单元测试即可。0.1.0 已在干净临时目录与隔离测试 profile 里完成安装验收，细节和可复现证据见 `docs/RELEASE.md`。

贡献：欢迎提交 issue 和 PR。修改行为时请补测试并同步 `CHANGELOG.md`。提交真实聊天快照、个人记忆或 API Key 到公开仓库前请先删除。

## License

[MIT](./LICENSE)。这是一个独立的第三方社区插件，不是 DeepSeek 官方产品；DeepSeek Harness 与 MemSearch 的名称和代码归各自权利人所有。

---

### English summary

**@xiaohai../dsh-cross-session-memory** is a local-first cross-session memory bundle for DeepSeek Harness (DSH). After every turn it writes a short deterministic Markdown snapshot (user request + final reply). At the next prompt it injects a configurable memory card, semantically related old memory (via an optional locally installed `memsearch` CLI), and recent relevant snapshots from other sessions. Recalled text is read-only context, not an instruction and not auto-sent to anyone else. Data stays on disk; recalled snippets do, however, become part of the model request sent to your configured model provider. No cloud backend, telemetry, or runtime npm dependencies. Tested against DSH `0.3.0-rc.4` on Windows x64 with Node 24. See `docs/DETAIL.md` for architecture, limits and threat model. MIT licensed; community project, not affiliated with DeepSeek.
