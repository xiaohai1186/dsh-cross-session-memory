/**
 * 手动集成检查：使用真实本机 MemSearch CLI 和一个临时记忆目录。
 * 不会读取真实记忆；默认不随单元测试运行。
 * 用法：node tests/integration.manual.mjs [memsearch 可执行文件路径]
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildRecallBlock, normalizeOptions } from '../index.js'

const cli = process.argv[2] || join(homedir(), '.local', 'bin', process.platform === 'win32' ? 'memsearch.exe' : 'memsearch')
if (!existsSync(cli)) throw new Error(`找不到 MemSearch CLI：${cli}；请传路径作为第一个参数`)

const workspaceRoot = mkdtempSync(join(tmpdir(), 'dsh-cross-session-memory-integration-'))
// MemSearch 只在路径中含 .memsearch 的索引目录写状态，因此让临时根保持与真实安装同形。
const root = join(workspaceRoot, '.memsearch')
const collection = `dsh_csm_selftest_${Date.now()}`
const milvusUri = join(root, 'milvus.db')
try {
  const opts = normalizeOptions({ sharedMemoryRoot: root, memsearchCmd: cli })
  mkdirSync(join(opts.memoryDir, 'sessions'), { recursive: true })
  writeFileSync(join(opts.memoryDir, opts.memoryCardFile), '# 长期偏好\n- 发布前先核对清单，并运行测试。\n', 'utf8')
  writeFileSync(join(opts.memoryDir, 'sessions', '2026-12-22.md'), [
    '# 2026-12-22｜跨会话记忆快照',
    '',
    '### 10:00 · session-0123456789abcdef · turn 1',
    '<!-- dsh-cross-session-memory session:session-0123456789abcdef turn:1 -->',
    '- 用户：历史发布清单是否已经核对？',
    '- 助手：已经逐项核对发布检查清单，但尚未实际上架。',
    '',
  ].join('\n'), 'utf8')
  const indexed = spawnSync(cli, ['index', opts.memoryDir, '--provider', 'onnx', '--default-collection', collection, '--milvus-uri', milvusUri], {
    cwd: root,
    env: { ...process.env, MEMSEARCH_NO_WATCH: '1' },
    encoding: 'utf8',
    timeout: 180000,
    windowsHide: true,
  })
  if (indexed.error) throw indexed.error
  if (indexed.status !== 0) throw new Error(`memsearch index 退出 ${indexed.status}: ${indexed.stderr || indexed.stdout}`)
  const stateFile = join(root, '.index-state.json')
  if (!existsSync(stateFile)) {
    console.error('MemSearch 没有在预期位置写 .index-state.json。stdout:', indexed.stdout)
    console.error('stderr:', indexed.stderr)
    console.error('临时根目录内容:', readdirSync(root, { withFileTypes: true }).map((entry) => ({ name: entry.name, dir: entry.isDirectory() })))
    throw new Error(`缺少索引状态文件：${stateFile}`)
  }
  const state = JSON.parse(readFileSync(stateFile, 'utf8'))
  if (state.collection !== collection) throw new Error(`collection 不一致：${state.collection}`)
  if (state.milvus_uri !== milvusUri) throw new Error(`milvus_uri 不一致：${state.milvus_uri}`)
  const logs = []
  const block = await buildRecallBlock(
    { logger: { info: (m) => logs.push(m), warn: (m) => logs.push(m) } },
    opts,
    '历史发布清单是否已经核对',
    'session-current0000000000',
    new AbortController().signal,
  )
  const ok = block.results.length > 0 && block.text.includes('历史发布清单是否已经核对') && block.text.includes('长期偏好')
  console.log(JSON.stringify({
    ok: Boolean(ok),
    indexExit: indexed.status,
    indexedFiles: state.indexed_files,
    indexedChunks: state.indexed_chunks,
    results: block.results.length,
    recent: block.recent.length,
    textChars: block.text.length,
    searchError: block.searchError,
    logs,
  }, null, 2))
  if (!ok) process.exitCode = 1
} finally {
  rmSync(workspaceRoot, { recursive: true, force: true })
}
