# 0.1.0 公开发布与验收记录

日期：2026-12-22（Asia/Shanghai）。公共包名 `@xiaohai../dsh-cross-session-memory`，版本 `0.1.0`，许可证 MIT。它是独立社区项目，不代表 DeepSeek 官方。

## 当前状态（2026-12-22 23:05 更新）

- **已公开发布到 npm**：`@xiaohai../dsh-cross-session-memory@0.1.0`，`dist-tags.latest = 0.1.0`。包页面：<https://www.npmjs.com/package/@xiaohai../dsh-cross-session-memory/v/0.1.0>；tarball：<https://registry.npmjs.org/@xiaohai../dsh-cross-session-memory/-/dsh-cross-session-memory-0.1.0.tgz>。
- **已公开源码**：GitHub 公共仓库 <https://github.com/xiaohai1186/dsh-cross-session-memory>，默认分支 `main`，初始发布提交 `7fefc84b4be76ef45ebc4b0673c1dea6bc0f1cab`。仓库已带 `dsh-plugin`、`deepseek-harness`、`memory` 等 topic；根目录源码含 `dsh.bundle` 与 `cordis.patch.yml`。
- **已完成验证**：公开版源码、简体中文说明和英文摘要、MIT 许可证、依赖降级、隐私清理、单元测试、真实 MemSearch 隔离集成测试、可安装 tarball、从公共 registry 的全新隔离 profile 安装与加载冒烟。
- **索引进展**：已向 `awesome-dsh-plugin/awesome-dsh-plugin` 提交真实 PR <https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/25594>，只新增 `data/plugins/xiaohai1186__dsh-cross-session-memory.yml` 一个文件（`category: memory`），未改生成的 README。**尚未被收录**：截至提交时仓库创建于 `2026-12-22T14:51:23Z`，贡献指南要求仓库满 24 小时；最早达标时间为 `2026-12-23T14:51:23Z`（北京时间 22:51）。此外 `PR check` 首次状态为 `action_required`，待维护者允许工作流运行；即使 CI 变绿，也须维护者审核合并后才算进入市场。**不要把已提 PR 或 npm 已发布说成已收录。**

## 发布坐标与完整性

- npm 包名：`@xiaohai../dsh-cross-session-memory`（按要求使用 npm 建议的 scope；内部插件 id 仍为 `dsh-cross-session-memory`，以免破坏状态文件和历史锚点）。
- 版本：`0.1.0`；许可证：MIT；运行时 npm 依赖：0；无 install/postinstall 脚本。
- 本地 tarball：`dist/xiaohai..-dsh-cross-session-memory-0.1.0.tgz`。
- tarball SHA-256：`1b7f33329041dd54439a49c0896a7e9a3fa82c8840204afd4ca3296b5dccf07e`。
- SHA-512 SRI：`sha512-o75SypgKIc4maVU6HZMkmrjmzbSn1QNWhRE3yUXkDWD9VBLMdi3wjLTu9brQa2CLXDzC6pRgs1wDkUyg7biiRg==`，与 registry 的 `dist.integrity` 一致。
- `pnpm view '@xiaohai../dsh-cross-session-memory' dist-tags version license --json` 返回 `latest: 0.1.0`、`version: 0.1.0`、`license: MIT`。

## 可复现验证

在项目根目录，用 DSH runtime 的 Node（v24.22.3）执行：

```sh
node --check index.js
node --test tests/memory.test.mjs
node tests/integration.manual.mjs
pnpm pack --pack-destination dist
```

本次结果：

- 语法检查退出码 0。
- 11 项单元测试：**11 pass / 0 fail**。
- 真实 MemSearch 0.4.30 集成（临时 `.memsearch`、独立数据库与 collection）：`{"ok":true,"indexExit":0,"indexedFiles":2,"indexedChunks":2,"results":1,"recent":1,"textChars":450,"searchError":"","logs":[]}`。默认个人索引文件未被改动，临时目录已清理。
- 打包退出码 0；tarball 33906 bytes，无运行时 npm 依赖、无 install/postinstall 脚本。

## 隔离安装与加载

最早一次是本地 tarball 的隔离安装；发布后另建 `im/_verify/csm-npm-install-check/home/profiles/verify`，从公共 registry 安装同版本。两者都不使用真实桌面 profile。为了在当前会话调用 DSH CLI，临时把调用打包版 pnpm 的包装器放进 PATH（DSH 转发安装时要求 PATH 中有 pnpm）。

```sh
DSH_HOME=<隔离测试 home> dsh plugin --profile verify add '@xiaohai../dsh-cross-session-memory@0.1.0' --store-dir E:/小海/pnpm-store
DSH_HOME=<隔离测试 home> dsh --profile verify --dump-config
```

本次结果：

- 从 npm 的 `plugin add` 退出码 0；pnpm 新增 1 个包，profile 依赖解析到公共 registry 的 scoped 包名。旧 unscoped 的本地 tarball 安装验证是发布前另一轮，不能与本次 npm 安装混淆。
- `--dump-config` 退出码 0，输出 13058 bytes，包含 scoped 包名和 `id: dsh-cross-session-memory`。
- 从已安装副本执行其单元测试：**11 pass / 0 fail**；安装副本是真实目录，不是指向工作区的 junction。
- `im/_verify/csm-npm-load-smoke.mjs` 通过已安装的 npm 包入口动态加载（不走工作区源码），核对：scoped installedName、installedVersion `0.1.0`、exportCount 23、handlers `["agent/pre-step","session/event"]`、`noRuntimeDependencies: true`、installedFrom 公共 registry。用临时配置根调用 `apply()` 后确认注册了这两个事件处理器；没有写入真实记忆。

## 第三方索引投递记录

本机已装 `dshmarket` 的 README 指向精选列表 <https://github.com/awesome-dsh-plugin/awesome-dsh-plugin>。贡献指南（2026-12-22 浏览器只读核对）要求：

1. 在公开 GitHub 仓库放置可运行的源码，根 `package.json` 声明 `dsh.bundle` 与 `cordis.patch.yml`；仓库须创建满 1 天并带 `dsh-plugin` topic。
2. 新增 `data/plugins/<owner>__<repo>.yml`，字段包括 GitHub URL、`name: owner/repo`、`category: memory`、英文单行描述（句号结尾），中文描述可选；该仓库与市场自动更新索引。
3. 向上游提交 PR。npm 发布本身不等于索引收录；最终以维护者合并回执和目录可查为准。

提交内容：

```yaml
url: https://github.com/xiaohai1186/dsh-cross-session-memory
name: xiaohai1186/dsh-cross-session-memory
category: memory
description:
  en: 'Local-first cross-session memory for DeepSeek Harness: saves deterministic per-turn session snapshots and recalls a fixed memory card, related past memories, and recent progress before model calls; optional memsearch retrieval is used when available, with local fallback.'
  zh: 'DeepSeek Harness 的本地优先跨会话记忆插件：每轮保存确定性的会话快照，并在模型调用前召回固定记忆卡、相关旧记忆与最近进度；本机有 memsearch 时可选用其检索，没有时仍可本地降级工作。'
```

PR 首轮检查：GitHub API 确认 `state=open`、`changed_files=1`、`additions=6`、`deletions=0`；workflow `PR check` 运行 #51088661527 结论 `action_required`（新人首次贡献工作流需要维护者放行，不是代码检查失败）。下一步是在北京时间 2026-12-23 22:51 后跟进仓库年龄校验、CI 与维护者反馈，并在同一条 PR 上按意见修正；不要把等待审核说成市场已可搜。

## 发布安全与后续

- 发布使用 npm 账号 `xiaohai..` 的短期 granular token（Write、All packages、绕过 2FA，仅本次使用）。发布后两个临时 token 均已从 npm 撤销，页面访问令牌数为 0；本地 `_secrets/npm-publish.npmrc` 与临时 CDP/提取脚本已删除，未写入仓库。
- 已发布的 npm `0.1.0` tarball 形成于公共仓库之前，`package.json` 尚无 `repository` 字段；这不影响现在从 npm 按名安装，也不影响索引按 GitHub 源码收录。榜单要从 npm 关联到仓库、显示下载量时要求包元数据回指仓库，可在维护者审核期间决定是否发补丁版补上，不能覆盖已发布的 `0.1.0`。
- 第三方索引收录、首次贡献工作流放行与仓库满 24 小时校验是未决项；npm 按名安装和公开源码访问已可用。GitHub 发布用的临时 PAT 在收尾时撤销并删除本地密文，不复用 npm 凭据。
