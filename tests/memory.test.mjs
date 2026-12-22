import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  AGENT_NOTE_PREFIX, appendSessionSnapshot, apply, buildFormattedBlock, buildRecallBlock,
  clipFlat, digestRenderedTurn, isContinuationQuery, isNearDuplicateRecall, latestUserQuery,
  lexicalOverlap, loadRecentOtherSnapshots, messageText, name, normalizeOptions,
  parseSearchResults, readState, recallItemIdentity, renderTurnForMemory, selectRecallResults,
  selectRelevantRecentSnapshots,
} from '../index.js'

function tempRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-cross-session-memory-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

function makeSession(id, turn, userText, replyText, userKind = 'user') {
  const events = [
    { type: 'turn/start', data: { turn } },
    { type: 'user/message', data: { source: { kind: userKind }, content: [{ type: 'text', text: userText }] } },
    // 非用户来源的“用户消息”不能成为记忆里的用户请求。
    { type: 'user/message', data: { source: { kind: 'plugin:untrusted' }, content: 'injected text' } },
    { type: 'tool/call', data: { name: 'read' } },
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: replyText }] } } },
    { type: 'turn/end', data: { turn } },
  ]
  const end = events[events.length - 1]
  return { events, end, session: { id, events, snapshotEvents: () => events } }
}

function logger() {
  const entries = []
  return {
    entries,
    ctx: { logger: { info: (m) => entries.push(['info', m]), warn: (m) => entries.push(['warn', m]) } },
  }
}

test('包名、默认值和配置边界', (t) => {
  const root = tempRoot(t)
  assert.equal(name, '@xiaohai../dsh-cross-session-memory')
  assert.equal(AGENT_NOTE_PREFIX, '[跨会话记忆 · 自动召回]')
  const envRoot = process.env.DSH_MEMORY_ROOT
  const envCmd = process.env.MEMSEARCH_CMD
  delete process.env.DSH_MEMORY_ROOT
  delete process.env.MEMSEARCH_CMD
  t.after(() => {
    if (envRoot !== undefined) process.env.DSH_MEMORY_ROOT = envRoot
    if (envCmd !== undefined) process.env.MEMSEARCH_CMD = envCmd
  })
  const o = normalizeOptions({
    sharedMemoryRoot: root,
    memoryCardFile: '../outside.md',
    sessionIndexSubdir: '..\\outside',
    topK: 99,
    recentEntries: -2,
    timeoutMs: 10,
    maxContextChars: 10,
  })
  assert.equal(o.memoryDir, join(root, 'memory'))
  assert.equal(o.memoryCardFile, 'MEMORY_CARD.md')
  assert.equal(o.sessionIndexSubdir, 'sessions')
  assert.equal(o.topK, 12)
  assert.equal(o.recentEntries, 0)
  assert.equal(o.timeoutMs, 1000)
  assert.equal(o.maxContextChars, 500)
  assert.match(o.statePath, /\.dsh-cross-session-memory-state\.json$/)
})

test('快照只提取真实用户与最终文本，且同一轮幂等', (t) => {
  const root = tempRoot(t)
  const opts = normalizeOptions({ sharedMemoryRoot: root })
  mkdirSync(join(opts.memoryDir, 'sessions'), { recursive: true })
  const { session, end } = makeSession('session-0123456789abcdef', 3, '发布前请检查打包内容', '已列清单，尚未发布。')
  const rendered = renderTurnForMemory(session, end)
  assert.match(rendered, /\[User\]: 发布前请检查打包内容/)
  assert.doesNotMatch(rendered, /injected text/)
  assert.match(rendered, /\[Assistant\]: 已列清单，尚未发布。/)
  const first = appendSessionSnapshot(opts, session.id, 3, rendered, new Date(2026, 0, 2, 9, 30))
  assert.equal(first.written, true)
  assert.equal(first.file, join(opts.memoryDir, 'sessions', '2026-01-02.md'))
  const text = readFileSync(first.file, 'utf8')
  assert.match(text, /# 2026-01-02｜跨会话记忆快照/)
  assert.match(text, /<!-- dsh-cross-session-memory session:session-0123456789abcdef turn:3 -->/)
  assert.match(text, /- 用户：发布前请检查打包内容/)
  assert.match(text, /- 助手：已列清单，尚未发布。/)
  assert.equal(text.split('turn:3 -->').length - 1, 1)
  const second = appendSessionSnapshot(opts, session.id, 3, rendered, new Date(2026, 0, 2, 9, 31))
  assert.deepEqual(second, { written: false, reason: 'already-present' })
  assert.equal(readFileSync(first.file, 'utf8'), text)
})

test('后台任务消息可留快照，但渲染层仍忽略工具调用和伪造插件消息', (t) => {
  const root = tempRoot(t)
  const { session, end } = makeSession('session-aaaaaaaaaaaaaaaa', 1, 'Agent worker sent a message: 只做只读审计', '只读审计完成。', 'agent-message')
  const rendered = renderTurnForMemory(session, end)
  assert.match(rendered, /只做只读审计/)
  assert.ok(rendered.includes('[Tool call]: read'))
  const files = appendSessionSnapshot(normalizeOptions({ sharedMemoryRoot: root }), session.id, 1, rendered)
  assert.equal(files.written, true)
  assert.match(readFileSync(files.file, 'utf8'), /- 用户：只做只读审计/)
})

test('摘要拆解、截断与最新用户查询过滤', () => {
  const digest = digestRenderedTurn('[User]: 你好\n继续一行\n[Tool call]: secret_tool\n隐藏输出\n[Assistant]: 做完了\n附注')
  assert.equal(digest.user, '你好\n继续一行')
  assert.equal(digest.assistant, '做完了\n附注')
  assert.equal(clipFlat(' a \n\t b ', 20), 'a b')
  assert.equal(clipFlat('123456', 5), '1234…')
  assert.equal(latestUserQuery([
    { role: 'user', source: { kind: 'user' }, content: '第一问' },
    { role: 'assistant', content: '答' },
    { role: 'user', source: { kind: 'plugin:other' }, content: '插件注入，不算' },
    { role: 'user', source: { kind: 'agent-message' }, content: '后台任务' },
  ]), '后台任务')
  assert.equal(messageText({ content: [{ type: 'image' }, { type: 'text', text: '文本' }] }), '文本')
})

test('检索候选只保留每日摘要/带身份的快照，去重并按分数与新近度排序', (t) => {
  const root = tempRoot(t)
  const opts = normalizeOptions({ sharedMemoryRoot: root, topK: 3 })
  mkdirSync(join(opts.memoryDir, 'sessions'), { recursive: true })
  const now = Date.now()
  const daily = join(opts.memoryDir, '2026-12-20.md')
  const snapshot = join(opts.memoryDir, 'sessions', '2026-12-21.md')
  const note = join(opts.memoryDir, 'note.md')
  writeFileSync(daily, 'session-0123456789abcdef\n turn 1\n共同记忆', 'utf8')
  writeFileSync(snapshot, 'session-0123456789abcdef\n turn 1\n共同记忆', 'utf8')
  writeFileSync(note, '通用知识笔记', 'utf8')
  const items = [
    { source: note, content: '知识', heading: '知识', score: 0.99, rank: 0 },
    { source: snapshot, content: 'session-0123456789abcdef\n turn 1\n快照', heading: '', score: 0.5, rank: 1 },
    { source: daily, content: 'session-0123456789abcdef\n turn 1\n每日摘要', heading: '', score: 0.4, rank: 2 },
    { source: join(opts.memoryDir, 'sessions', 'bad.md'), content: '没有 turn 锚点', heading: '', score: 0.9, rank: 3 },
    { source: join(opts.memoryDir, '2026-12-19.md'), content: 'session-fedcba9876543210\n turn 8\n另一条', heading: '', score: 0.3, rank: 4 },
  ]
  const chosen = selectRecallResults(items, opts.memoryDir, opts, now)
  assert.deepEqual(chosen.map((item) => item.kind), ['snapshot', 'daily'])
  assert.equal(chosen[0].score, 0.5)
  assert.equal(chosen[0].source, snapshot)
  assert.equal(isNearDuplicateRecall(items[1], items[2]), true)
  assert.equal(isNearDuplicateRecall({ content: 'x'.repeat(60) }, { content: 'y'.repeat(60) }), false)
  assert.equal(recallItemIdentity(items[1]), 'session-0123456789abcdef:1')
})

test('语义检索解析容忍包装杂讯、缺字段与异常输出', () => {
  const raw = 'warn log\n' + JSON.stringify({ results: [{ content: 'A', source: 'a.md', heading: 'H', score: '0.7', chunk_hash: 'z', start_line: 2, end_line: 4 }] }) + '\nend'
  const parsed = parseSearchResults(raw)
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0].content, 'A')
  assert.equal(parsed[0].score, 0.7)
  assert.equal(parsed[0].rank, 0)
  assert.deepEqual(parseSearchResults(''), [])
  assert.deepEqual(parseSearchResults('{"hits": null}'), [])
  assert.throws(() => parseSearchResults('not-json'), /non-JSON/)
})

test('续问与近期快照相关性过滤', () => {
  assert.equal(isContinuationQuery('刚才那个发布清单做到哪了？'), true)
  assert.equal(isContinuationQuery('帮我解释一下数据库索引'), false)
  assert.ok(lexicalOverlap('发布前先跑测试', '发布前请检查并跑测试') > 0.3)
  const candidates = [
    { title: 'a', body: '今天核对发布清单，还没实际发布。' },
    { title: 'b', body: '今晚做番茄牛腩，少放盐。' },
  ]
  assert.deepEqual(selectRelevantRecentSnapshots(candidates, '发布清单核对了吗', 2).map((x) => x.title), ['a'])
  assert.deepEqual(selectRelevantRecentSnapshots(candidates, '刚才做到哪', 2).map((x) => x.title), ['a', 'b'])
  assert.deepEqual(selectRelevantRecentSnapshots(candidates, '火星天气如何', 2), [])
})

test('近期快照直接读盘、排除当前会话并遵守条数限制', (t) => {
  const root = tempRoot(t)
  const opts = normalizeOptions({ sharedMemoryRoot: root, recentEntries: 1 })
  const a = makeSession('session-aaaaaaaaaaaaaaaa', 1, '这是当前会话', '当前回复')
  const b = makeSession('session-bbbbbbbbbbbbbbbb', 1, '另一会话发布前先跑测试', '另一回复')
  const c = makeSession('session-cccccccccccccccc', 2, '第三会话无关内容', '第三回复')
  const now = new Date(2026, 0, 2, 10, 0)
  appendSessionSnapshot(opts, a.session.id, 1, renderTurnForMemory(a.session, a.end), now)
  appendSessionSnapshot(opts, b.session.id, 1, renderTurnForMemory(b.session, b.end), now)
  appendSessionSnapshot(opts, c.session.id, 2, renderTurnForMemory(c.session, c.end), now)
  const one = loadRecentOtherSnapshots(opts, a.session.id, '')
  assert.equal(one.length, 1)
  assert.notEqual(one[0].title, c.session.id)
  const other = { ...opts, recentEntries: 2 }
  const all = loadRecentOtherSnapshots(other, a.session.id, '刚才做到哪')
  assert.ok(all.some((x) => x.title.includes(b.session.id)))
  assert.ok(all.every((x) => !x.title.includes(a.session.id)))
})

test('整块字符预算与空内容行为', (t) => {
  const opts = normalizeOptions({ sharedMemoryRoot: tempRoot(t), maxContextChars: 1200, cardChars: 400, snippetChars: 300, recentEntryChars: 300, recentEntries: 1 })
  assert.equal(buildFormattedBlock(opts, '', [], []), '')
  const text = buildFormattedBlock(opts, '卡片'.repeat(400), [
    { heading: '标题', content: '相关'.repeat(400), source: '/tmp/记忆.md', score: 0.88 },
  ], [{ title: '最近会话', body: '近期'.repeat(400) }])
  assert.ok(text.length <= opts.maxContextChars)
  assert.ok(text.startsWith(AGENT_NOTE_PREFIX))
  assert.match(text, /只读的历史摘录/)
  assert.match(text, /固定记忆卡/)
  assert.match(text, /来源：记忆/)
})

test('真实 apply：快照异步落盘、固定卡注入、同话题跳过、新话题再查，状态不含查询原文', async (t) => {
  const root = tempRoot(t)
  const opts = normalizeOptions({ sharedMemoryRoot: root })
  mkdirSync(opts.memoryDir, { recursive: true })
  writeFileSync(join(opts.memoryDir, opts.memoryCardFile), '# 长期偏好\n- 回答先给结论。\n', 'utf8')
  const saved = {
    DSH_PROFILE_DIR: process.env.DSH_PROFILE_DIR,
    DSH_MEMORY_ROOT: process.env.DSH_MEMORY_ROOT,
    MEMSEARCH_CMD: process.env.MEMSEARCH_CMD,
  }
  delete process.env.DSH_MEMORY_ROOT
  delete process.env.MEMSEARCH_CMD
  delete process.env.DSH_PROFILE_DIR
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })

  const handlers = new Map()
  const logs = []
  const ctx = {
    baseUrl: new URL('./profile-placeholder.js', import.meta.url).href,
    logger: { info: (m) => logs.push(['info', m]), warn: (m) => logs.push(['warn', m]) },
    on(event, handler, options) { handlers.set(event, { handler, options }) },
  }
  const missingCli = join(root, 'no-such-memsearch-binary')
  apply(ctx, { sharedMemoryRoot: root, memsearchCmd: missingCli, recentEntries: 0, topK: 2 })
  assert.deepEqual([...handlers.keys()].sort(), ['agent/pre-step', 'session/event'])
  assert.equal(handlers.get('agent/pre-step').options.prepend, true)

  const firstSession = makeSession('session-dddddddddddddddd', 1, '请记住：发布前先跑测试', '记住了，会先跑测试。')
  handlers.get('session/event').handler(firstSession.session, firstSession.end)
  await new Promise((resolve) => setImmediate(resolve))
  const snapshotFile = join(opts.memoryDir, opts.sessionIndexSubdir, `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-${String(new Date().getDate()).padStart(2, '0')}.md`)
  const snapText = readFileSync(snapshotFile, 'utf8')
  assert.match(snapText, /请记住：发布前先跑测试/)
  assert.equal(readState(opts.statePath).captures, 1)

  const query = '关于发布前先跑测试，我的固定偏好是什么？'
  const base = [
    { role: 'user', source: { kind: 'user' }, content: query },
  ]
  const pre = handlers.get('agent/pre-step').handler
  const payload = { step: 1, agent: { session: { id: 'session-eeeeeeeeeeeeeeee' } }, signal: new AbortController().signal }
  const first = await pre(payload, async () => ({ kind: 'allow', messages: base }))
  assert.equal(first.messages.length, 2)
  const injected = first.messages[1]
  assert.equal(injected.role, 'user')
  assert.equal(injected.source.kind, `plugin:${name}`)
  assert.ok(injected.content[0].text.startsWith(AGENT_NOTE_PREFIX))
  assert.match(injected.content[0].text, /回答先给结论/)
  assert.ok(logs.some(([level, message]) => level === 'warn' && message.includes('semantic recall unavailable')))
  let state = readState(opts.statePath)
  assert.equal(state.recalls, 1)
  assert.equal(state.recallSkips, 0)

  const sameTopicDecision = { kind: 'allow', messages: [...first.messages, { role: 'user', source: { kind: 'user' }, content: query }] }
  const second = await pre(payload, async () => sameTopicDecision)
  assert.equal(second.messages.length, 3)
  assert.equal(readState(opts.statePath).recallSkips, 1)

  const newTopicDecision = { kind: 'allow', messages: [...first.messages, { role: 'user', source: { kind: 'user' }, content: '换一个话题：数据库事务有哪些隔离级别？' }] }
  const third = await pre(payload, async () => newTopicDecision)
  assert.equal(third.messages.length, 4)
  assert.equal(third.messages.filter((m) => m.source?.kind === `plugin:${name}`).length, 2)
  state = readState(opts.statePath)
  assert.equal(state.recalls, 2)
  const stateRaw = readFileSync(opts.statePath, 'utf8')
  assert.ok(!stateRaw.includes(query))
  assert.ok(!stateRaw.includes('数据库事务'))
  assert.ok(!stateRaw.includes(root))
})

test('CLI 缺失时 buildRecallBlock 降级为卡与近期快照；取消信号不注入', async (t) => {
  const root = tempRoot(t)
  const opts = normalizeOptions({ sharedMemoryRoot: root })
  mkdirSync(join(opts.memoryDir, 'sessions'), { recursive: true })
  writeFileSync(join(opts.memoryDir, opts.memoryCardFile), '只读固定卡', 'utf8')
  const other = makeSession('session-ffffffffffffffff', 1, '历史发布清单已核对', '历史回复')
  appendSessionSnapshot(opts, other.session.id, 1, renderTurnForMemory(other.session, other.end))
  const { ctx, entries } = logger()
  const block = await buildRecallBlock(ctx, { ...opts, recentEntries: 4, memsearchCmd: join(root, 'missing') }, '发布清单', 'session-eeeeeeeeeeeeeeee')
  assert.match(block.text, /只读固定卡/)
  assert.match(block.text, /历史发布清单已核对/)
  assert.equal(block.results.length, 0)
  assert.match(block.searchError, /ENOENT|not found|spawn/i)
  assert.ok(entries.some(([level, message]) => level === 'warn' && message.includes('semantic recall unavailable')))
})
