import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { evaluateIntentGate } from '../src/executionKernel/intentGate.js'
import type { WorkingMemorySnapshot } from '../src/executionKernel/types.js'
import { pruneMessagesForCompaction } from '../src/services/compact/compactionPruning.js'
import {
  assembleStartContext,
  DEFAULT_PASSIVE_EVIDENCE_MAX_TOKENS,
} from '../src/services/contextAssembly/contextAssembler.js'
import {
  createContextualHybridRetriever,
  structuredNodesToContextualChunks,
} from '../src/services/contextRetrieval/contextualHybridStore.js'
import { TemporalMemoryStore } from '../src/services/memory/temporalMemory.js'
import type { Message } from '../src/types/message.js'
import {
  estimatePruningTokens,
  pruneByRelevance,
} from '../src/utils/relevancePruning.js'

export type ContextEvalSuiteCase = {
  id: string
  suite: string
  query: string
  targetText: string
  noise: string[]
  constraint?: string
  relevantIds?: string[]
  expectedAssetIds?: string[]
}

export type ContextEvalSuiteReport = {
  generatedAt: string
  totalCases: number
  suiteCounts: Record<string, number>
  metrics: {
    zhPruningRecall: number
    zhPruningHits: number
    zhPruningTotal: number
    staticPrefixCacheHitRate: number
    deduplicatedLineCount: number
    passiveEvidenceCapEnforced: boolean
    constraintRetention: number
    hybridMrrAt5: number
    decisionOverrideAccuracy: number
    crossModalAccuracy: number
  }
}

export async function loadContextEvalSuites(
  suitesDir: string = 'eval/suites',
): Promise<ContextEvalSuiteCase[]> {
  const entries = (await readdir(suitesDir))
    .filter(name => name.endsWith('.jsonl'))
    .sort()
  const cases: ContextEvalSuiteCase[] = []

  for (const name of entries) {
    const raw = await readFile(join(suitesDir, name), 'utf8')
    const lines = raw
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean)

    for (const line of lines) {
      const parsed = JSON.parse(line) as ContextEvalSuiteCase
      if (
        !parsed.id ||
        !parsed.suite ||
        !parsed.query ||
        !parsed.targetText ||
        !Array.isArray(parsed.noise)
      ) {
        throw new Error(`Invalid eval case in ${name}: ${line}`)
      }
      cases.push(parsed)
    }
  }

  return cases
}

function makeMessage(uuid: string, content: string, createdAt: number): Message {
  return {
    type: 'user',
    uuid,
    timestamp: new Date(createdAt).toISOString(),
    message: {
      role: 'user',
      content,
      created_at: createdAt,
    },
  } as unknown as Message
}

export async function evaluateContextSuites(
  cases: readonly ContextEvalSuiteCase[],
): Promise<ContextEvalSuiteReport> {
  const suiteCounts: Record<string, number> = {}
  let zhPruningHits = 0

  for (const testCase of cases) {
    suiteCounts[testCase.suite] = (suiteCounts[testCase.suite] ?? 0) + 1
    const messages: Message[] = [
      ...testCase.noise.map((noiseText, idx) =>
        makeMessage(`noise-${idx}`, noiseText, (idx + 1) * 1_000),
      ),
      makeMessage('target', testCase.targetText, 50_000),
      makeMessage('current', testCase.query, 60_000),
    ]
    const pruned = pruneByRelevance(messages, {
      targetTokens: estimatePruningTokens(testCase.targetText) + 12,
      preserveRecent: 1,
      taskContext: testCase.query,
    })
    if (pruned.some(msg => String(msg.uuid) === 'target')) {
      zhPruningHits += 1
    }
  }

  // 1. Prefix-Cache stability across 10 simulated turns.
  const hashes: string[] = []
  for (let turn = 0; turn < 10; turn++) {
    const assembled = assembleStartContext({
      cwd: '/repo/openclaude',
      staticProjectDirectives: ['Use TypeScript strict mode'],
      retrievedContext: `<retrieved-context>\nTurn ${turn} snippet\n</retrieved-context>`,
      rollingTaskMemory: {
        activeObjective: '实现全量架构升级',
        tasks: [`执行第 ${turn} 轮任务`],
        requirements: ['保持前缀稳定', '保持前缀稳定'],
        commitments: [],
      },
      currentTaskState: {
        activeTask: '实现全量架构升级',
        currentRequest: `第 ${turn} 轮请求`,
        latestAssistantCommitment: null,
      },
      transcriptContextLines: [`User: 第 ${turn} 轮对话`],
      userPrompt: `继续第 ${turn} 轮`,
    })
    hashes.push(assembled.staticPrefixHash)
  }
  const baseHash = hashes[0]
  const cacheHits = hashes.slice(1).filter(hash => hash === baseHash).length
  const staticPrefixCacheHitRate =
    hashes.length > 1 ? cacheHits / (hashes.length - 1) : 1

  const dedupSample = assembleStartContext({
    cwd: '/repo/openclaude',
    rollingTaskMemory: {
      activeObjective: '重构上下文装配',
      tasks: ['重构上下文装配'],
      requirements: ['所有 SQL 必须参数化', '所有 SQL 必须参数化'],
      commitments: [],
    },
    currentTaskState: {
      activeTask: '重构上下文装配',
      currentRequest: '继续',
      latestAssistantCommitment: null,
    },
    conversationAnchors: ['User task: 重构上下文装配'],
    retrievedContext: `<retrieved-context>\n${'长中文证据内容测试截断上限。'.repeat(220)}\n</retrieved-context>`,
    userPrompt: '继续',
  })

  // 2. 50-round simulated compaction constraint retention.
  const workingMemory: WorkingMemorySnapshot = {
    schemaVersion: 1,
    activeObjective: '升级上下文与多模态架构',
    hardConstraints: [
      '所有数据库查询必须使用参数化预处理',
      '严禁新增 Python 代码或依赖',
    ],
    rejectedApproaches: ['不引入 LangGraph', '不强依赖外部独立向量库'],
    activeAssetIds: ['img_01', 'doc_01', 'aud_01'],
    assetLinks: [
      {
        sourceId: 'aud_01',
        relation: 'refers_to',
        targetId: 'img_01',
        updatedAt: '2027-01-01T10:00:00.000Z',
      },
      {
        sourceId: 'img_01',
        relation: 'maps_to',
        targetId: 'doc_01#p4',
        updatedAt: '2027-01-01T10:00:00.000Z',
      },
    ],
    revision: 1,
    updatedAt: '2027-01-01T10:00:00.000Z',
  }
  let history: Message[] = [makeMessage('sys', 'base system', 0)]
  let keptRounds = 0
  for (let r = 1; r <= 50; r++) {
    history.push(makeMessage(`u-${r}`, `第 ${r} 轮普通对话内容`, r * 1_000))
    history = await pruneMessagesForCompaction(history, {
      availableSpace: 500,
      effectiveWindow: 8_192,
      workingMemory,
      contextRetrievalMode: 'mixed',
    })
    const joined = history
      .map(m => (typeof m.message?.content === 'string' ? m.message.content : ''))
      .join('\n')
    if (
      workingMemory.hardConstraints.every(c => joined.includes(c)) &&
      workingMemory.rejectedApproaches.every(rej => joined.includes(rej))
    ) {
      keptRounds += 1
    }
  }
  const constraintRetention = keptRounds / 50

  // 3. Hybrid retrieval MRR@5 on hybrid-retrieval suite.
  const hybridCases = cases.filter(c => c.suite === 'hybrid-retrieval')
  const hybridRetriever = createContextualHybridRetriever({
    chunks: structuredNodesToContextualChunks(
      hybridCases.map(c => ({
        id: c.id,
        title: c.id,
        content: c.targetText,
        metadata: { sourcePath: `eval/${c.id}.md` },
      })),
    ),
  })
  let rrSum = 0
  for (const hc of hybridCases) {
    const res = await hybridRetriever.search({ query: hc.query, topK: 5 })
    const rank = res.items.findIndex(item => item.id === hc.id)
    if (rank >= 0) rrSum += 1 / (rank + 1)
  }
  const hybridMrrAt5 = hybridCases.length > 0 ? rrSum / hybridCases.length : 1

  // 4. Temporal memory decision override accuracy.
  const overridePairs: Array<[string, string, string]> = [
    ['状态管理采用 Bloc 框架', '不再使用 Bloc，状态管理改用 Riverpod', '状态管理'],
    ['向量存储采用 Qdrant 服务', '废弃 Qdrant，向量存储改用 SQLite', '向量存储'],
    ['编排采用 LangGraph 静态图', '不再使用 LangGraph，编排改用 executionKernel', '编排'],
    ['PDF 采用整包 base64 传输', '放弃整包 base64，PDF 改用按页渲染', 'PDF'],
    ['测试框架采用 Jest', '弃用 Jest，测试框架改用 Bun test', '测试框架'],
  ]
  let overrideHits = 0
  for (const [oldS, newS, q] of overridePairs) {
    const mem = new TemporalMemoryStore()
    const first = mem.upsertFactWithConflictResolution({
      category: 'architecture_decision',
      statement: oldS,
      evidenceRefs: ['m1'],
      confidence: 0.9,
      source: 'explicit_user',
    })
    const second = mem.upsertFactWithConflictResolution({
      category: 'architecture_decision',
      statement: newS,
      evidenceRefs: ['m2'],
      confidence: 0.95,
      source: 'explicit_user',
    })
    const active = mem.queryFacts({ query: q, includeSuperseded: false })
    if (
      second.decision === 'INVALIDATE' &&
      second.supersededFactId === first.fact.id &&
      active.some(f => f.id === second.fact.id) &&
      !active.some(f => f.id === first.fact.id)
    ) {
      overrideHits += 1
    }
  }
  const decisionOverrideAccuracy = overrideHits / overridePairs.length

  // 5. Cross-modal reference resolution accuracy.
  const crossModalPrompts = [
    { prompt: '按刚才那张图改登录弹窗', target: 'img_01' },
    { prompt: '参考文档第 4 页的重试规则', target: 'doc_01#p4' },
    { prompt: '根据刚才语音里提的要求补单测', target: 'aud_01' },
    { prompt: '查看 doc_01#p12 的架构图', target: 'doc_01#p12' },
    { prompt: '重新确认 img_01 的错误码', target: 'img_01' },
    { prompt: '核对 aud_01 转写内容', target: 'aud_01' },
    { prompt: '按刚才那张图和文档第 4 页调整逻辑', target: 'doc_01#p4' },
    { prompt: '参考 page 4 的规范修改', target: 'doc_01#p4' },
  ]
  let cmHits = 0
  for (const item of crossModalPrompts) {
    const frame = await evaluateIntentGate({ prompt: item.prompt, workingMemory })
    if (frame.resolvedReferences.some(r => r.targetId === item.target)) {
      cmHits += 1
    }
  }
  const crossModalAccuracy = cmHits / crossModalPrompts.length

  return {
    generatedAt: new Date().toISOString(),
    totalCases: cases.length,
    suiteCounts,
    metrics: {
      zhPruningRecall: cases.length > 0 ? zhPruningHits / cases.length : 0,
      zhPruningHits,
      zhPruningTotal: cases.length,
      staticPrefixCacheHitRate,
      deduplicatedLineCount: dedupSample.stats.deduplicatedLines,
      passiveEvidenceCapEnforced:
        dedupSample.stats.evidenceTruncated &&
        dedupSample.stats.passiveEvidenceTokens <=
          DEFAULT_PASSIVE_EVIDENCE_MAX_TOKENS,
      constraintRetention,
      hybridMrrAt5,
      decisionOverrideAccuracy,
      crossModalAccuracy,
    },
  }
}

async function main(): Promise<void> {
  const cases = await loadContextEvalSuites()
  const report = await evaluateContextSuites(cases)
  const outDir = 'reports'
  await mkdir(outDir, { recursive: true })
  const outPath = join(outDir, 'context-eval-final.json')
  await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  console.log(
    JSON.stringify(
      {
        outPath,
        totalCases: report.totalCases,
        suiteCounts: report.suiteCounts,
        metrics: report.metrics,
      },
      null,
      2,
    ),
  )
}

if (import.meta.main) {
  await main()
}
