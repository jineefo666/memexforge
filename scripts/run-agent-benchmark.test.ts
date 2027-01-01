import { describe, expect, test } from 'bun:test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  type BenchmarkCategory,
  compareBenchmarkReports,
  estimateModelCostUsd,
  loadBenchmarkTasks,
  parseCliStreamJsonOutput,
  renderBenchmarkMarkdown,
  runBenchmarkSuite,
} from './run-agent-benchmark.js'

describe('run-agent-benchmark', () => {
  test('loads all 16 valid tasks across all 6 evaluation dimensions', async () => {
    const tasks = await loadBenchmarkTasks()
    expect(tasks.length).toBe(16)

    const categories = new Set<BenchmarkCategory>(tasks.map(t => t.category))
    expect(categories).toEqual(
      new Set<BenchmarkCategory>([
        'coding',
        'cli',
        'tool_accuracy',
        'long_context',
        'rag',
        'multimodal',
      ]),
    )
  })

  test('runs offline self-check benchmark and embeds L1 context suite metrics', async () => {
    const report = await runBenchmarkSuite({
      mode: 'offline',
      includeContextSuites: true,
    })

    expect(report.mode).toBe('offline')
    expect(report.totalTasks).toBe(16)
    expect(report.passedCount).toBe(16)
    expect(report.passAt1).toBe(1)
    expect(report.toolAccuracy).toBe(1)
    expect(report.contextSuiteMetrics).toBeDefined()
    expect(report.contextSuiteMetrics?.constraintRetention).toBe(1)
    expect(report.contextSuiteMetrics?.crossModalAccuracy).toBe(1)
    expect(report.contextSuiteMetrics?.hybridMrrAt5).toBeGreaterThanOrEqual(0.8)
  })

  test('aggregates live metrics via injected executor and renders diff markdown', async () => {
    const baseline = await runBenchmarkSuite({
      mode: 'offline',
      limit: 2,
      includeContextSuites: false,
    })

    const live = await runBenchmarkSuite({
      mode: 'live',
      model: 'mock-model',
      limit: 2,
      includeContextSuites: false,
      executor: async (task, workspaceDir) => {
        if (task.id === 'code-bugfix-parser' && task.referencePatchFiles) {
          for (const [rel, content] of Object.entries(task.referencePatchFiles)) {
            await writeFile(join(workspaceDir, rel), content, 'utf8')
          }
          return {
            outputText: 'Fixed CSV parser',
            toolCalls: [
              { name: 'Read', status: 'success' },
              { name: 'Edit', status: 'success' },
              { name: 'Bash', status: 'success' },
            ],
            inputTokens: 1000,
            outputTokens: 200,
            cacheReadInputTokens: 700,
            firstTokenMs: 120,
            totalMs: 900,
            costUsd: 0.01,
          }
        }
        return {
          outputText: 'Incomplete attempt',
          toolCalls: [{ name: 'Read', status: 'success' }],
          inputTokens: 1500,
          outputTokens: 100,
          cacheReadInputTokens: 300,
          firstTokenMs: 250,
          totalMs: 1800,
          costUsd: 0.02,
          cliFailedFirstAttempt: true,
        }
      },
    })

    expect(live.passedCount).toBe(1)
    expect(live.totalTasks).toBe(2)
    expect(live.passAt1).toBe(0.5)
    expect(live.totalInputTokens).toBe(2500)
    expect(live.totalCacheReadTokens).toBe(1000)
    expect(live.prefixCacheHitRate).toBe(0.2857)
    expect(live.tokensPerResolvedTask).toBe(2800)

    const diff = compareBenchmarkReports(live, baseline)
    expect(diff.passAt1Delta).toBe(-0.5)
    expect(diff.regressions).toEqual(['code-feature-rate-limiter'])
    expect(diff.improvements).toEqual([])

    const markdown = renderBenchmarkMarkdown(live, diff)
    expect(markdown).toContain('MemexForge Coding Agent Benchmark 报告')
    expect(markdown).toContain('退化题目：code-feature-rate-limiter')
  })

  test('parses CLI stream-json output defensively', () => {
    const stdout = [
      '{"type":"assistant","message":{"content":[{"type":"text","text":"Working..."},{"type":"tool_use","name":"Read"}]}}',
      '{"type":"result","usage":{"input_tokens":500,"output_tokens":120,"cache_read_input_tokens":200},"total_cost_usd":0.003}',
    ].join('\n')
    const parsed = parseCliStreamJsonOutput(stdout, 1000, 150)
    expect(parsed.outputText).toBe('Working...')
    expect(parsed.toolCalls).toEqual([{ name: 'Read', status: 'success' }])
    expect(parsed.inputTokens).toBe(500)
    expect(parsed.outputTokens).toBe(120)
    expect(parsed.cacheReadInputTokens).toBe(200)
    expect(parsed.costUsd).toBe(0.003)
  })

  test('estimates realistic model-aware cost for deepseek-flash', () => {
    const cost = estimateModelCostUsd('deepseek-flash', 385103, 19986, 2309120, 3.579725)
    expect(cost).toBeCloseTo(0.180878, 5)
    expect(cost).toBeLessThan(0.5)
    const fallback = estimateModelCostUsd('claude-opus-5-6', 1000, 500, 0, 1.23)
    expect(fallback).toBe(1.23)
  })

  test('loads and passes hard SWE/Terminal benchmark suite offline', async () => {
    const tasks = await loadBenchmarkTasks('eval/benchmark/hard-swe-terminal-v1.jsonl')
    expect(tasks.length).toBe(6)
    const report = await runBenchmarkSuite({
      mode: 'offline',
      tasksPath: 'eval/benchmark/hard-swe-terminal-v1.jsonl',
      includeContextSuites: false,
    })
    expect(report.totalTasks).toBe(6)
    expect(report.passedCount).toBe(6)
    expect(report.passAt1).toBe(1)
  })
})
