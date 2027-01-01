import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
  type ContextEvalSuiteReport,
  evaluateContextSuites,
  loadContextEvalSuites,
} from './eval-context-suites.js'

export type BenchmarkCategory =
  | 'coding'
  | 'cli'
  | 'tool_accuracy'
  | 'long_context'
  | 'rag'
  | 'multimodal'

export type BenchmarkTask = {
  id: string
  name: string
  category: BenchmarkCategory
  difficulty: 'easy' | 'medium' | 'hard'
  prompt: string
  files: Record<string, string>
  referencePatchFiles?: Record<string, string>
  referenceOutput?: string
  expectedTools: string[]
  forbiddenPatterns?: string[]
  verifyCommand?: string
  expectedOutputPatterns?: string[]
  maxTokensBudget: number
}

export type BenchmarkToolCall = {
  name: string
  status: 'success' | 'error'
  durationMs?: number
}

export type BenchmarkExecutionResult = {
  outputText: string
  toolCalls: BenchmarkToolCall[]
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens: number
  firstTokenMs: number
  totalMs: number
  costUsd: number
  cliFailedFirstAttempt?: boolean
  error?: string
}

export type BenchmarkVerificationResult = {
  passed: boolean
  verifyExitCode?: number
  verifyOutput?: string
  missingPatterns: string[]
  forbiddenHits: string[]
}

export type BenchmarkTaskReport = {
  id: string
  name: string
  category: BenchmarkCategory
  difficulty: BenchmarkTask['difficulty']
  passed: boolean
  toolAccuracy: number
  toolFailureRate: number
  cliFirstTrySuccess: boolean
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens: number
  firstTokenMs: number
  totalMs: number
  costUsd: number
  withinTokenBudget: boolean
  missingPatterns: string[]
  forbiddenHits: string[]
  verifyExitCode?: number
  verifyOutput?: string
  error?: string
}

export type BenchmarkCategorySummary = {
  category: BenchmarkCategory
  total: number
  passed: number
  passRate: number
  avgToolAccuracy: number
  avgTotalMs: number
}

export type BenchmarkReport = {
  generatedAt: string
  mode: 'offline' | 'live'
  model: string
  tasksPath: string
  totalTasks: number
  passedCount: number
  passAt1: number
  toolAccuracy: number
  cliFirstTrySuccessRate: number
  avgFirstTokenMs: number
  avgTotalMs: number
  totalInputTokens: number
  totalOutputTokens: number
  totalCacheReadTokens: number
  prefixCacheHitRate: number
  tokensPerResolvedTask: number
  totalCostUsd: number
  categoryBreakdown: BenchmarkCategorySummary[]
  contextSuiteMetrics?: ContextEvalSuiteReport['metrics']
  tasks: BenchmarkTaskReport[]
}

export type BenchmarkDiffReport = {
  baselineModel: string
  currentModel: string
  passAt1Delta: number
  toolAccuracyDelta: number
  tokensPerResolvedTaskDelta: number
  totalCostUsdDelta: number
  avgFirstTokenMsDelta: number
  regressions: string[]
  improvements: string[]
}

export type BenchmarkExecutor = (
  task: BenchmarkTask,
  workspaceDir: string,
) => Promise<BenchmarkExecutionResult>

export type RunBenchmarkOptions = {
  mode?: 'offline' | 'live'
  tasksPath?: string
  category?: BenchmarkCategory
  limit?: number
  model?: string
  toolProfile?: 'core' | 'full'
  executor?: BenchmarkExecutor
  includeContextSuites?: boolean
  timeoutMs?: number
}

const VALID_CATEGORIES = new Set<BenchmarkCategory>([
  'coding',
  'cli',
  'tool_accuracy',
  'long_context',
  'rag',
  'multimodal',
])

const DEFAULT_TASKS_PATH = 'eval/benchmark/coding-agent-v1.jsonl'
const DEFAULT_VERIFY_TIMEOUT_MS = 30_000
const DEFAULT_LIVE_TIMEOUT_MS = 180_000

export async function loadBenchmarkTasks(
  filePath: string = DEFAULT_TASKS_PATH,
): Promise<BenchmarkTask[]> {
  const raw = await readFile(filePath, 'utf8')
  const tasks: BenchmarkTask[] = []
  const lines = raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.length > 0 && !line.startsWith('#'))

  for (const line of lines) {
    const parsed = JSON.parse(line) as BenchmarkTask
    if (
      !parsed.id ||
      !parsed.name ||
      !VALID_CATEGORIES.has(parsed.category) ||
      !parsed.prompt ||
      typeof parsed.files !== 'object' ||
      parsed.files === null ||
      !Array.isArray(parsed.expectedTools) ||
      typeof parsed.maxTokensBudget !== 'number'
    ) {
      throw new Error(`Invalid benchmark task in ${filePath}: ${line}`)
    }
    tasks.push(parsed)
  }

  return tasks
}

async function writeFixtureFiles(
  workspaceDir: string,
  files: Record<string, string>,
): Promise<void> {
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = join(workspaceDir, relPath)
    await mkdir(dirname(absPath), { recursive: true })
    await writeFile(absPath, content, 'utf8')
  }
}

function runShellCommand(
  command: string,
  cwd: string,
  timeoutMs: number,
  env?: NodeJS.ProcessEnv,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise(resolvePromise => {
    const child = spawn(command, {
      cwd,
      shell: true,
      env: env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let finished = false
    const timer = setTimeout(() => {
      if (finished) return
      finished = true
      child.kill('SIGKILL')
      resolvePromise({
        exitCode: 124,
        stdout,
        stderr: `${stderr}\nCommand timed out after ${timeoutMs}ms`.trim(),
      })
    }, timeoutMs)

    child.stdout.on('data', chunk => {
      stdout += String(chunk)
    })
    child.stderr.on('data', chunk => {
      stderr += String(chunk)
    })
    child.on('error', err => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      resolvePromise({ exitCode: 1, stdout, stderr: err.message })
    })
    child.on('close', code => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      resolvePromise({ exitCode: code ?? 1, stdout, stderr })
    })
  })
}

export async function runTaskVerification(
  workspaceDir: string,
  task: BenchmarkTask,
  outputText: string,
  timeoutMs: number = DEFAULT_VERIFY_TIMEOUT_MS,
): Promise<BenchmarkVerificationResult> {
  let verifyExitCode: number | undefined
  let verifyOutput: string | undefined

  if (task.verifyCommand) {
    const result = await runShellCommand(
      task.verifyCommand,
      workspaceDir,
      timeoutMs,
    )
    verifyExitCode = result.exitCode
    verifyOutput = `${result.stdout}\n${result.stderr}`.trim()
  }

  const missingPatterns: string[] = []
  for (const pattern of task.expectedOutputPatterns ?? []) {
    const normalized = pattern.replace(/^\(\?i\)/, '')
    const flags = pattern.startsWith('(?i)') ? 'i' : ''
    const regex = new RegExp(normalized, flags)
    if (!regex.test(outputText)) {
      missingPatterns.push(pattern)
    }
  }

  const forbiddenHits: string[] = []
  const fileContents: string[] = []
  for (const relPath of Object.keys(task.referencePatchFiles ?? {})) {
    try {
      fileContents.push(await readFile(join(workspaceDir, relPath), 'utf8'))
    } catch {
      // Ignore missing patch file during forbidden check.
    }
  }
  const combinedHaystack = `${outputText}\n${fileContents.join('\n')}`
  for (const pattern of task.forbiddenPatterns ?? []) {
    const regex = new RegExp(pattern, 'i')
    if (regex.test(combinedHaystack)) {
      forbiddenHits.push(pattern)
    }
  }

  const commandOk = verifyExitCode === undefined || verifyExitCode === 0
  const passed =
    commandOk && missingPatterns.length === 0 && forbiddenHits.length === 0

  return {
    passed,
    verifyExitCode,
    verifyOutput,
    missingPatterns,
    forbiddenHits,
  }
}

function estimateTokensFromText(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4))
}

export async function executeTaskOffline(
  task: BenchmarkTask,
  workspaceDir: string,
): Promise<BenchmarkExecutionResult> {
  const startedAt = Date.now()
  if (task.referencePatchFiles) {
    await writeFixtureFiles(workspaceDir, task.referencePatchFiles)
  }
  const outputText = task.referenceOutput ?? `Completed ${task.id}.`
  const elapsed = Math.max(1, Date.now() - startedAt)
  const promptTokens = estimateTokensFromText(
    `${task.prompt}\n${Object.values(task.files).join('\n')}`,
  )
  const outputTokens = estimateTokensFromText(
    `${outputText}\n${Object.values(task.referencePatchFiles ?? {}).join('\n')}`,
  )
  return {
    outputText,
    toolCalls: task.expectedTools.map(name => ({
      name,
      status: 'success' as const,
      durationMs: 12,
    })),
    inputTokens: promptTokens,
    outputTokens,
    cacheReadInputTokens: Math.floor(promptTokens * 0.6),
    firstTokenMs: Math.min(80, elapsed + 10),
    totalMs: elapsed,
    costUsd: Number(
      ((promptTokens * 0.000002) + (outputTokens * 0.000008)).toFixed(6),
    ),
    cliFailedFirstAttempt: false,
  }
}

export function parseCliStreamJsonOutput(
  stdout: string,
  totalMs: number,
  firstTokenMs: number,
): BenchmarkExecutionResult {
  const toolCalls: BenchmarkToolCall[] = []
  const textParts: string[] = []
  let inputTokens = 0
  let outputTokens = 0
  let cacheReadInputTokens = 0
  let costUsd = 0
  let parsedAnyJson = false

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line.startsWith('{')) continue
    try {
      const event = JSON.parse(line) as Record<string, unknown>
      parsedAnyJson = true
      if (event.type === 'assistant' && event.message && typeof event.message === 'object') {
        const msg = event.message as { content?: unknown }
        if (Array.isArray(msg.content)) {
          for (const block of msg.content) {
            if (!block || typeof block !== 'object') continue
            const typed = block as { type?: string; text?: string; name?: string }
            if (typed.type === 'text' && typeof typed.text === 'string') {
              textParts.push(typed.text)
            } else if (typed.type === 'tool_use' && typeof typed.name === 'string') {
              toolCalls.push({ name: typed.name, status: 'success' })
            }
          }
        }
      } else if (event.type === 'result') {
        if (typeof event.result === 'string' && textParts.length === 0) {
          textParts.push(event.result)
        }
        const usage = event.usage as Record<string, unknown> | undefined
        if (usage) {
          inputTokens = Number(usage.input_tokens ?? usage.inputTokens ?? 0)
          outputTokens = Number(usage.output_tokens ?? usage.outputTokens ?? 0)
          cacheReadInputTokens = Number(
            usage.cache_read_input_tokens ?? usage.cacheReadInputTokens ?? 0,
          )
        }
        if (typeof event.total_cost_usd === 'number') {
          costUsd = event.total_cost_usd
        }
      }
    } catch {
      // Ignore malformed non-JSON lines.
    }
  }

  return {
    outputText: parsedAnyJson ? textParts.join('\n').trim() : stdout.trim(),
    toolCalls,
    inputTokens,
    outputTokens,
    cacheReadInputTokens,
    firstTokenMs,
    totalMs,
    costUsd,
    cliFailedFirstAttempt: toolCalls.some(
      call => call.name.toLowerCase() === 'bash' && call.status === 'error',
    ),
  }
}

const CORE_TOOL_LIST =
  'Bash,Read,Edit,Write,Glob,Grep,DocSearch,MemorySearch,InspectAsset'
const LIVE_OPERATIONAL_PROMPT =
  'When asset handles (img_*, doc_*, aud_*) are mentioned, inspect workspace assets/ or InspectAsset before answering. Before finishing any code edit or refactor, run the relevant tests and fix any failures.'

export function estimateModelCostUsd(
  model: string,
  inputTokens: number,
  outputTokens: number,
  cacheReadInputTokens: number,
  reportedCostUsd: number,
): number {
  const m = model.toLowerCase()
  let rates: { input: number; cacheRead: number; output: number } | null = null
  if (m.includes('deepseek')) {
    rates = { input: 0.28, cacheRead: 0.028, output: 0.42 }
  } else if (m.includes('qwen')) {
    rates = { input: 0.4, cacheRead: 0.1, output: 1.2 }
  } else if (m.includes('gemini')) {
    rates = { input: 0.3, cacheRead: 0.075, output: 1.2 }
  } else if (m.includes('glm')) {
    rates = { input: 0.5, cacheRead: 0.1, output: 1.5 }
  } else if (m.startsWith('gpt-')) {
    rates = { input: 1.25, cacheRead: 0.125, output: 5.0 }
  }
  if (!rates) return reportedCostUsd
  const cost =
    (inputTokens / 1_000_000) * rates.input +
    (cacheReadInputTokens / 1_000_000) * rates.cacheRead +
    (outputTokens / 1_000_000) * rates.output
  return Number(cost.toFixed(6))
}

export async function executeTaskLive(
  task: BenchmarkTask,
  workspaceDir: string,
  options: { model?: string; timeoutMs?: number; toolProfile?: 'core' | 'full' } = {},
): Promise<BenchmarkExecutionResult> {
  const cliPath = resolve('dist/cli.mjs')
  const toolProfile = options.toolProfile ?? 'core'
  const args = [
    cliPath,
    '-p',
    task.prompt,
    '--output-format',
    'stream-json',
    '--verbose',
    '--permission-mode',
    'bypassPermissions',
    '--allow-dangerously-skip-permissions',
    '--append-system-prompt',
    LIVE_OPERATIONAL_PROMPT,
  ]
  if (toolProfile === 'core') {
    args.push('--tools', CORE_TOOL_LIST)
  }
  if (options.model) {
    args.push('--model', options.model)
  }

  const startedAt = Date.now()
  let firstTokenMs = 0
  const timeoutMs = options.timeoutMs ?? DEFAULT_LIVE_TIMEOUT_MS

  return new Promise(resolvePromise => {
    const child = spawn(process.execPath.includes('node') ? process.execPath : 'node', args, {
      cwd: workspaceDir,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let finished = false

    const timer = setTimeout(() => {
      if (finished) return
      finished = true
      child.kill('SIGKILL')
      const totalMs = Date.now() - startedAt
      resolvePromise({
        ...parseCliStreamJsonOutput(stdout, totalMs, firstTokenMs || totalMs),
        error: `Timed out after ${timeoutMs}ms`,
      })
    }, timeoutMs)

    child.stdout.on('data', chunk => {
      if (firstTokenMs === 0) firstTokenMs = Date.now() - startedAt
      stdout += String(chunk)
    })
    child.stderr.on('data', chunk => {
      stderr += String(chunk)
    })
    child.on('error', err => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      const totalMs = Date.now() - startedAt
      resolvePromise({
        outputText: '',
        toolCalls: [],
        inputTokens: 0,
        outputTokens: 0,
        cacheReadInputTokens: 0,
        firstTokenMs: totalMs,
        totalMs,
        costUsd: 0,
        error: err.message,
      })
    })
    child.on('close', code => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      const totalMs = Date.now() - startedAt
      const parsed = parseCliStreamJsonOutput(
        stdout,
        totalMs,
        firstTokenMs || totalMs,
      )
      if (code !== 0 && !parsed.error) {
        parsed.error = stderr.trim() || `CLI exited with code ${code}`
      }
      resolvePromise(parsed)
    })
  })
}

function computeToolAccuracy(
  expectedTools: readonly string[],
  observedCalls: readonly BenchmarkToolCall[],
): number {
  if (expectedTools.length === 0) return 1
  const observedNames = new Set(observedCalls.map(c => c.name.toLowerCase()))
  let hits = 0
  for (const tool of expectedTools) {
    if (observedNames.has(tool.toLowerCase())) hits += 1
  }
  return hits / expectedTools.length
}

function round(value: number, digits = 4): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

export async function runBenchmarkSuite(
  options: RunBenchmarkOptions = {},
): Promise<BenchmarkReport> {
  const mode = options.mode ?? 'offline'
  const tasksPath = options.tasksPath ?? DEFAULT_TASKS_PATH
  const allTasks = await loadBenchmarkTasks(tasksPath)
  let selected = options.category
    ? allTasks.filter(t => t.category === options.category)
    : allTasks
  if (typeof options.limit === 'number' && options.limit > 0) {
    selected = selected.slice(0, options.limit)
  }

  const executor: BenchmarkExecutor =
    options.executor ??
    (mode === 'offline'
      ? executeTaskOffline
      : (task, dir) =>
          executeTaskLive(task, dir, {
            model: options.model,
            timeoutMs: options.timeoutMs,
            toolProfile: options.toolProfile,
          }))

  const taskReports: BenchmarkTaskReport[] = []

  for (const task of selected) {
    const workspaceDir = await mkdtemp(join(tmpdir(), `mf-bench-${task.id}-`))
    try {
      await writeFixtureFiles(workspaceDir, task.files)
      const execution = await executor(task, workspaceDir)
      const verification = await runTaskVerification(
        workspaceDir,
        task,
        execution.outputText,
      )
      const toolAccuracy = computeToolAccuracy(
        task.expectedTools,
        execution.toolCalls,
      )
      const failedTools = execution.toolCalls.filter(
        c => c.status === 'error',
      ).length
      const toolFailureRate =
        execution.toolCalls.length > 0
          ? failedTools / execution.toolCalls.length
          : 0
      const cliFirstTrySuccess =
        !execution.cliFailedFirstAttempt && verification.passed
      const totalTokens = execution.inputTokens + execution.outputTokens
      const resolvedModel =
        options.model ?? (mode === 'offline' ? 'offline-reference' : 'default')
      const computedCostUsd =
        mode === 'live'
          ? estimateModelCostUsd(
              resolvedModel,
              execution.inputTokens,
              execution.outputTokens,
              execution.cacheReadInputTokens,
              execution.costUsd,
            )
          : execution.costUsd
      const verifySnippet =
        !verification.passed && verification.verifyOutput
          ? verification.verifyOutput.replace(/\s+/g, ' ').slice(0, 240)
          : undefined

      taskReports.push({
        id: task.id,
        name: task.name,
        category: task.category,
        difficulty: task.difficulty,
        passed: verification.passed,
        toolAccuracy: round(toolAccuracy),
        toolFailureRate: round(toolFailureRate),
        cliFirstTrySuccess,
        inputTokens: execution.inputTokens,
        outputTokens: execution.outputTokens,
        cacheReadInputTokens: execution.cacheReadInputTokens,
        firstTokenMs: execution.firstTokenMs,
        totalMs: execution.totalMs,
        costUsd: round(computedCostUsd, 6),
        withinTokenBudget: totalTokens <= task.maxTokensBudget,
        missingPatterns: verification.missingPatterns,
        forbiddenHits: verification.forbiddenHits,
        verifyExitCode: verification.verifyExitCode,
        verifyOutput: verifySnippet,
        error: execution.error,
      })
    } finally {
      await rm(workspaceDir, { recursive: true, force: true })
    }
  }

  const totalTasks = taskReports.length
  const passedCount = taskReports.filter(t => t.passed).length
  const totalInputTokens = taskReports.reduce((s, t) => s + t.inputTokens, 0)
  const totalOutputTokens = taskReports.reduce((s, t) => s + t.outputTokens, 0)
  const totalCacheReadTokens = taskReports.reduce(
    (s, t) => s + t.cacheReadInputTokens,
    0,
  )
  const totalCostUsd = round(
    taskReports.reduce((s, t) => s + t.costUsd, 0),
    6,
  )

  const byCategory = new Map<BenchmarkCategory, BenchmarkTaskReport[]>()
  for (const report of taskReports) {
    const list = byCategory.get(report.category) ?? []
    list.push(report)
    byCategory.set(report.category, list)
  }

  const categoryBreakdown: BenchmarkCategorySummary[] = Array.from(
    byCategory.entries(),
  ).map(([category, items]) => ({
    category,
    total: items.length,
    passed: items.filter(i => i.passed).length,
    passRate: round(items.filter(i => i.passed).length / items.length),
    avgToolAccuracy: round(
      items.reduce((s, i) => s + i.toolAccuracy, 0) / items.length,
    ),
    avgTotalMs: Math.round(
      items.reduce((s, i) => s + i.totalMs, 0) / items.length,
    ),
  }))

  let contextSuiteMetrics: ContextEvalSuiteReport['metrics'] | undefined
  if (options.includeContextSuites !== false) {
    const cases = await loadContextEvalSuites()
    const ctxReport = await evaluateContextSuites(cases)
    contextSuiteMetrics = ctxReport.metrics
  }

  return {
    generatedAt: new Date().toISOString(),
    mode,
    model: options.model ?? (mode === 'offline' ? 'offline-reference' : 'default'),
    tasksPath,
    totalTasks,
    passedCount,
    passAt1: totalTasks > 0 ? round(passedCount / totalTasks) : 0,
    toolAccuracy:
      totalTasks > 0
        ? round(
            taskReports.reduce((s, t) => s + t.toolAccuracy, 0) / totalTasks,
          )
        : 0,
    cliFirstTrySuccessRate:
      totalTasks > 0
        ? round(
            taskReports.filter(t => t.cliFirstTrySuccess).length / totalTasks,
          )
        : 0,
    avgFirstTokenMs:
      totalTasks > 0
        ? Math.round(
            taskReports.reduce((s, t) => s + t.firstTokenMs, 0) / totalTasks,
          )
        : 0,
    avgTotalMs:
      totalTasks > 0
        ? Math.round(
            taskReports.reduce((s, t) => s + t.totalMs, 0) / totalTasks,
          )
        : 0,
    totalInputTokens,
    totalOutputTokens,
    totalCacheReadTokens,
    prefixCacheHitRate:
      totalInputTokens + totalCacheReadTokens > 0
        ? round(totalCacheReadTokens / (totalInputTokens + totalCacheReadTokens))
        : 0,
    tokensPerResolvedTask:
      passedCount > 0
        ? Math.round((totalInputTokens + totalOutputTokens) / passedCount)
        : 0,
    totalCostUsd,
    categoryBreakdown,
    contextSuiteMetrics,
    tasks: taskReports,
  }
}

export function compareBenchmarkReports(
  current: BenchmarkReport,
  baseline: BenchmarkReport,
): BenchmarkDiffReport {
  const baseById = new Map(baseline.tasks.map(t => [t.id, t]))
  const regressions: string[] = []
  const improvements: string[] = []

  for (const task of current.tasks) {
    const prev = baseById.get(task.id)
    if (!prev) continue
    if (prev.passed && !task.passed) regressions.push(task.id)
    if (!prev.passed && task.passed) improvements.push(task.id)
  }

  return {
    baselineModel: baseline.model,
    currentModel: current.model,
    passAt1Delta: round(current.passAt1 - baseline.passAt1),
    toolAccuracyDelta: round(current.toolAccuracy - baseline.toolAccuracy),
    tokensPerResolvedTaskDelta:
      current.tokensPerResolvedTask - baseline.tokensPerResolvedTask,
    totalCostUsdDelta: round(current.totalCostUsd - baseline.totalCostUsd, 6),
    avgFirstTokenMsDelta: current.avgFirstTokenMs - baseline.avgFirstTokenMs,
    regressions,
    improvements,
  }
}

export function renderBenchmarkMarkdown(
  report: BenchmarkReport,
  diff?: BenchmarkDiffReport,
): string {
  const lines: string[] = [
    `# MemexForge Coding Agent Benchmark 报告`,
    ``,
    `- 生成时间：\`${report.generatedAt}\``,
    `- 运行模式：\`${report.mode}\``,
    `- 模型标识：\`${report.model}\``,
    `- 题目来源：\`${report.tasksPath}\``,
    ``,
    `## 核心总览`,
    ``,
    `| 指标 | 数值 |`,
    `|---|---|`,
    `| Pass@1 | ${(report.passAt1 * 100).toFixed(2)}% (${report.passedCount}/${report.totalTasks}) |`,
    `| 工具调用准确率 | ${(report.toolAccuracy * 100).toFixed(2)}% |`,
    `| CLI 首次成功率 | ${(report.cliFirstTrySuccessRate * 100).toFixed(2)}% |`,
    `| Prefix Cache 命中率 | ${(report.prefixCacheHitRate * 100).toFixed(2)}% |`,
    `| 单成功任务 Token 消耗 | ${report.tokensPerResolvedTask} |`,
    `| 平均首字延迟 (TTFT) | ${report.avgFirstTokenMs} ms |`,
    `| 平均总耗时 | ${report.avgTotalMs} ms |`,
    `| 总估算费用 | $${report.totalCostUsd.toFixed(6)} |`,
    ``,
    `## 分维度汇总（6 维）`,
    ``,
    `| 维度 | 通过数 | 通过率 | 工具准确率 | 平均耗时(ms) |`,
    `|---|---|---|---|---|`,
  ]

  for (const row of report.categoryBreakdown) {
    lines.push(
      `| \`${row.category}\` | ${row.passed}/${row.total} | ${(row.passRate * 100).toFixed(1)}% | ${(row.avgToolAccuracy * 100).toFixed(1)}% | ${row.avgTotalMs} |`,
    )
  }

  if (report.contextSuiteMetrics) {
    const m = report.contextSuiteMetrics
    lines.push(
      ``,
      `## L1 上下文 / RAG / 多模态内核指标`,
      ``,
      `| 指标 | 数值 |`,
      `|---|---|`,
      `| 中文剪枝召回率 (\`zhPruningRecall\`) | ${(m.zhPruningRecall * 100).toFixed(2)}% |`,
      `| 静态前缀缓存命中率 (\`staticPrefixCacheHitRate\`) | ${(m.staticPrefixCacheHitRate * 100).toFixed(2)}% |`,
      `| 长上下文约束保持率 (\`constraintRetention\`) | ${(m.constraintRetention * 100).toFixed(2)}% |`,
      `| 混合检索 MRR@5 (\`hybridMrrAt5\`) | ${m.hybridMrrAt5.toFixed(4)} |`,
      `| 时序记忆覆写准确率 (\`decisionOverrideAccuracy\`) | ${(m.decisionOverrideAccuracy * 100).toFixed(2)}% |`,
      `| 跨模态关联准确率 (\`crossModalAccuracy\`) | ${(m.crossModalAccuracy * 100).toFixed(2)}% |`,
    )
  }

  if (diff) {
    lines.push(
      ``,
      `## 基线对比（\`${diff.baselineModel}\` → \`${diff.currentModel}\`）`,
      ``,
      `- Pass@1 变化：${diff.passAt1Delta >= 0 ? '+' : ''}${(diff.passAt1Delta * 100).toFixed(2)}%`,
      `- 工具准确率变化：${diff.toolAccuracyDelta >= 0 ? '+' : ''}${(diff.toolAccuracyDelta * 100).toFixed(2)}%`,
      `- 单成功任务 Token 变化：${diff.tokensPerResolvedTaskDelta >= 0 ? '+' : ''}${diff.tokensPerResolvedTaskDelta}`,
      `- 总费用变化：${diff.totalCostUsdDelta >= 0 ? '+' : ''}$${diff.totalCostUsdDelta.toFixed(6)}`,
      `- 退化题目：${diff.regressions.length > 0 ? diff.regressions.join(', ') : '无'}`,
      `- 改进题目：${diff.improvements.length > 0 ? diff.improvements.join(', ') : '无'}`,
    )
  }

  lines.push(
    ``,
    `## 题目明细`,
    ``,
    `| ID | 维度 | 难度 | 结果 | 工具准确率 | Tokens (in/out) | 耗时(ms) | 备注 |`,
    `|---|---|---|---|---|---|---|---|`,
  )
  for (const t of report.tasks) {
    const parts: string[] = []
    if (t.error) parts.push(t.error.replace(/\|/g, '/'))
    if (t.missingPatterns.length > 0) parts.push(`缺模式: ${t.missingPatterns.join(',')}`)
    if (t.forbiddenHits.length > 0) parts.push(`命中禁用: ${t.forbiddenHits.join(',')}`)
    if (!t.passed && t.verifyOutput) parts.push(t.verifyOutput.replace(/\|/g, '/'))
    const note = parts.length > 0 ? parts.join(' | ') : '-'
    lines.push(
      `| \`${t.id}\` | \`${t.category}\` | ${t.difficulty} | ${t.passed ? 'PASS' : 'FAIL'} | ${(t.toolAccuracy * 100).toFixed(0)}% | ${t.inputTokens}/${t.outputTokens} | ${t.totalMs} | ${note} |`,
    )
  }

  return `${lines.join('\n')}\n`
}

function parseCliArgs(argv: readonly string[]): {
  mode: 'offline' | 'live'
  model?: string
  toolProfile: 'core' | 'full'
  category?: BenchmarkCategory
  limit?: number
  tasksPath?: string
  outPrefix: string
  comparePath?: string
} {
  let mode: 'offline' | 'live' = 'offline'
  let model: string | undefined
  let toolProfile: 'core' | 'full' = 'core'
  let category: BenchmarkCategory | undefined
  let limit: number | undefined
  let tasksPath: string | undefined
  let outPrefix = 'reports/benchmark-latest'
  let comparePath: string | undefined

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const next = argv[i + 1]
    if (arg === '--mode' && (next === 'offline' || next === 'live')) {
      mode = next
      i++
    } else if (arg === '--model' && next) {
      model = next
      i++
    } else if (arg === '--tool-profile' && (next === 'core' || next === 'full')) {
      toolProfile = next
      i++
    } else if (arg === '--category' && next && VALID_CATEGORIES.has(next as BenchmarkCategory)) {
      category = next as BenchmarkCategory
      i++
    } else if (arg === '--limit' && next) {
      limit = Number.parseInt(next, 10)
      i++
    } else if (arg === '--tasks' && next) {
      tasksPath = next
      i++
    } else if (arg === '--out' && next) {
      outPrefix = next
      i++
    } else if (arg === '--compare' && next) {
      comparePath = next
      i++
    }
  }

  return { mode, model, toolProfile, category, limit, tasksPath, outPrefix, comparePath }
}

if (import.meta.main) {
  const args = parseCliArgs(process.argv.slice(2))
  const report = await runBenchmarkSuite({
    mode: args.mode,
    model: args.model,
    toolProfile: args.toolProfile,
    category: args.category,
    limit: args.limit,
    tasksPath: args.tasksPath,
  })
  let diff: BenchmarkDiffReport | undefined
  if (args.comparePath) {
    const baselineRaw = await readFile(args.comparePath, 'utf8')
    const baseline = JSON.parse(baselineRaw) as BenchmarkReport
    diff = compareBenchmarkReports(report, baseline)
  }

  const jsonPath = `${args.outPrefix}.json`
  const mdPath = `${args.outPrefix}.md`
  await mkdir(dirname(jsonPath), { recursive: true })
  await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  await writeFile(mdPath, renderBenchmarkMarkdown(report, diff), 'utf8')

  console.log(
    `[eval:benchmark] mode=${report.mode} model=${report.model} pass@1=${(report.passAt1 * 100).toFixed(2)}% (${report.passedCount}/${report.totalTasks}) toolAcc=${(report.toolAccuracy * 100).toFixed(2)}%`,
  )
  console.log(`[eval:benchmark] wrote ${jsonPath} and ${mdPath}`)
  if (report.passAt1 < 1 && args.mode === 'offline') {
    process.exitCode = 1
  }
}
