import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export type BackendProbeEnv = 'dev' | 'staging' | 'prod'

export type BackendProbeCase = {
  id: string
  name: string
  method: 'GET' | 'HEAD' | 'OPTIONS' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  url: string
  headers?: Record<string, string>
  body?: unknown
  expectedStatus: number | number[]
  expectedBodyPatterns?: string[]
  expectedJsonFields?: Record<string, unknown>
  maxLatencyMs?: number
}

export type BackendProbeSuite = {
  name: string
  cases: BackendProbeCase[]
}

export type BackendProbeCaseResult = {
  id: string
  name: string
  method: string
  url: string
  passed: boolean
  statusCode?: number
  latencyMs: number
  error?: string
  failedAssertions: string[]
}

export type BackendProbeReport = {
  generatedAt: string
  suiteName: string
  env: BackendProbeEnv
  allowMutations: boolean
  totalCases: number
  passedCount: number
  failedCount: number
  passRate: number
  avgLatencyMs: number
  cases: BackendProbeCaseResult[]
}

export type RunBackendProbeOptions = {
  env?: BackendProbeEnv
  allowMutations?: boolean
  timeoutMs?: number
  envVars?: Record<string, string | undefined>
  fetchFn?: typeof fetch
}

const READ_ONLY_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])
const ENV_PLACEHOLDER_PATTERN = /\{\{env:([A-Z0-9_]+)\}\}/g

export function resolveSecretPlaceholders(
  input: string,
  envVars: Record<string, string | undefined>,
  resolvedSecrets: Set<string>,
): string {
  return input.replace(ENV_PLACEHOLDER_PATTERN, (_match, varName: string) => {
    const value = envVars[varName]
    if (!value) {
      throw new Error(`Missing required environment variable: ${varName}`)
    }
    resolvedSecrets.add(value)
    return value
  })
}

function redactSecrets(text: string, secrets: readonly string[]): string {
  let out = text
  for (const secret of secrets) {
    if (secret && secret.length > 0) {
      out = out.split(secret).join('********')
    }
  }
  return out
}

function resolveJsonPath(obj: unknown, dotPath: string): unknown {
  const parts = dotPath.split('.').filter(Boolean)
  let current: unknown = obj
  for (const part of parts) {
    if (current === null || typeof current !== 'object') return undefined
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

function resolveBodyValue(
  value: unknown,
  envVars: Record<string, string | undefined>,
  secrets: Set<string>,
): unknown {
  if (typeof value === 'string') {
    return resolveSecretPlaceholders(value, envVars, secrets)
  }
  if (Array.isArray(value)) {
    return value.map(item => resolveBodyValue(item, envVars, secrets))
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) {
      out[k] = resolveBodyValue(v, envVars, secrets)
    }
    return out
  }
  return value
}

export async function runBackendProbeSuite(
  suite: BackendProbeSuite,
  options: RunBackendProbeOptions = {},
): Promise<BackendProbeReport> {
  const env: BackendProbeEnv = options.env ?? 'dev'
  const allowMutations = options.allowMutations ?? false
  const timeoutMs = options.timeoutMs ?? 15_000
  const envVars = options.envVars ?? process.env
  const fetchFn = options.fetchFn ?? fetch
  const results: BackendProbeCaseResult[] = []

  for (const testCase of suite.cases) {
    const secrets = new Set<string>()
    const startedAt = Date.now()
    const failedAssertions: string[] = []
    let statusCode: number | undefined
    let error: string | undefined
    let resolvedUrl = testCase.url

    try {
      if (env === 'prod' && !READ_ONLY_METHODS.has(testCase.method) && !allowMutations) {
        throw new Error(
          `PROD_MUTATION_BLOCKED: Refused ${testCase.method} in prod environment without allowMutations=true.`,
        )
      }

      resolvedUrl = resolveSecretPlaceholders(testCase.url, envVars, secrets)
      const headers: Record<string, string> = {}
      for (const [k, v] of Object.entries(testCase.headers ?? {})) {
        headers[k] = resolveSecretPlaceholders(v, envVars, secrets)
      }

      let bodyStr: string | undefined
      if (testCase.body !== undefined) {
        const resolvedBody = resolveBodyValue(testCase.body, envVars, secrets)
        bodyStr = JSON.stringify(resolvedBody)
        if (!Object.keys(headers).some(k => k.toLowerCase() === 'content-type')) {
          headers['content-type'] = 'application/json'
        }
      }

      const response = await fetchFn(resolvedUrl, {
        method: testCase.method,
        headers,
        body: bodyStr,
        signal: AbortSignal.timeout(timeoutMs),
      })
      statusCode = response.status
      const rawBody = await response.text()
      const latencyMs = Math.max(0, Date.now() - startedAt)

      const allowedStatuses = Array.isArray(testCase.expectedStatus)
        ? testCase.expectedStatus
        : [testCase.expectedStatus]
      if (!allowedStatuses.includes(statusCode)) {
        failedAssertions.push(
          `Expected status ${allowedStatuses.join('|')}, got ${statusCode}`,
        )
      }

      if (testCase.maxLatencyMs !== undefined && latencyMs > testCase.maxLatencyMs) {
        failedAssertions.push(
          `Latency ${latencyMs}ms exceeded SLA ${testCase.maxLatencyMs}ms`,
        )
      }

      for (const pattern of testCase.expectedBodyPatterns ?? []) {
        const regex = new RegExp(pattern)
        if (!regex.test(rawBody)) {
          failedAssertions.push(`Response body missing pattern: ${pattern}`)
        }
      }

      if (testCase.expectedJsonFields) {
        let parsed: unknown
        try {
          parsed = JSON.parse(rawBody)
        } catch {
          failedAssertions.push('Response body is not valid JSON')
          parsed = undefined
        }
        if (parsed !== undefined) {
          for (const [dotPath, expectedValue] of Object.entries(
            testCase.expectedJsonFields,
          )) {
            const actualValue = resolveJsonPath(parsed, dotPath)
            if (JSON.stringify(actualValue) !== JSON.stringify(expectedValue)) {
              failedAssertions.push(
                `JSON field ${dotPath} expected ${JSON.stringify(expectedValue)}, got ${JSON.stringify(actualValue)}`,
              )
            }
          }
        }
      }

      const secretList = Array.from(secrets)
      results.push({
        id: testCase.id,
        name: testCase.name,
        method: testCase.method,
        url: redactSecrets(resolvedUrl, secretList),
        passed: failedAssertions.length === 0,
        statusCode,
        latencyMs,
        failedAssertions: failedAssertions.map(a => redactSecrets(a, secretList)),
      })
    } catch (err) {
      const secretList = Array.from(secrets)
      const message = err instanceof Error ? err.message : String(err)
      error = redactSecrets(message, secretList)
      results.push({
        id: testCase.id,
        name: testCase.name,
        method: testCase.method,
        url: redactSecrets(resolvedUrl, secretList),
        passed: false,
        statusCode,
        latencyMs: Math.max(0, Date.now() - startedAt),
        error,
        failedAssertions: failedAssertions.map(a => redactSecrets(a, secretList)),
      })
    }
  }

  const totalCases = results.length
  const passedCount = results.filter(r => r.passed).length
  const failedCount = totalCases - passedCount
  const avgLatencyMs =
    totalCases > 0
      ? Math.round(results.reduce((s, r) => s + r.latencyMs, 0) / totalCases)
      : 0

  return {
    generatedAt: new Date().toISOString(),
    suiteName: suite.name,
    env,
    allowMutations,
    totalCases,
    passedCount,
    failedCount,
    passRate: totalCases > 0 ? Math.round((passedCount / totalCases) * 10000) / 10000 : 0,
    avgLatencyMs,
    cases: results,
  }
}

export function renderBackendProbeMarkdown(report: BackendProbeReport): string {
  const lines: string[] = [
    `# 后台接口探针报告：${report.suiteName}`,
    ``,
    `- 生成时间：\`${report.generatedAt}\``,
    `- 目标环境：\`${report.env}\`（写操作允许：\`${report.allowMutations}\`）`,
    `- 通过率：${(report.passRate * 100).toFixed(2)}%（${report.passedCount}/${report.totalCases}）`,
    `- 平均耗时：${report.avgLatencyMs} ms`,
    ``,
    `| ID | 方法 | 状态码 | 耗时(ms) | 结果 | 详情 |`,
    `|---|---|---|---|---|---|`,
  ]
  for (const c of report.cases) {
    const detail = c.error
      ? c.error
      : c.failedAssertions.length > 0
        ? c.failedAssertions.join('; ')
        : '-'
    lines.push(
      `| \`${c.id}\` | \`${c.method}\` | ${c.statusCode ?? '-'} | ${c.latencyMs} | ${c.passed ? 'PASS' : 'FAIL'} | ${detail.replace(/\|/g, '/')} |`,
    )
  }
  return `${lines.join('\n')}\n`
}

function parseCliArgs(argv: readonly string[]): {
  suitePath: string
  env: BackendProbeEnv
  allowMutations: boolean
  outPrefix: string
} {
  let suitePath = 'eval/probes/example-backend-probe.json'
  let env: BackendProbeEnv = 'dev'
  let allowMutations = false
  let outPrefix = 'reports/backend-probe-latest'

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const next = argv[i + 1]
    if (arg === '--suite' && next) {
      suitePath = next
      i++
    } else if (arg === '--env' && (next === 'dev' || next === 'staging' || next === 'prod')) {
      env = next
      i++
    } else if (arg === '--allow-mutations') {
      allowMutations = true
    } else if (arg === '--out' && next) {
      outPrefix = next
      i++
    }
  }
  return { suitePath, env, allowMutations, outPrefix }
}

if (import.meta.main) {
  const args = parseCliArgs(process.argv.slice(2))
  const raw = await readFile(args.suitePath, 'utf8')
  const suite = JSON.parse(raw) as BackendProbeSuite
  const report = await runBackendProbeSuite(suite, {
    env: args.env,
    allowMutations: args.allowMutations,
  })
  const jsonPath = `${args.outPrefix}.json`
  const mdPath = `${args.outPrefix}.md`
  await mkdir(dirname(jsonPath), { recursive: true })
  await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  await writeFile(mdPath, renderBackendProbeMarkdown(report), 'utf8')

  console.log(
    `[probe:backend] suite="${report.suiteName}" env=${report.env} pass=${report.passedCount}/${report.totalCases} avgLatency=${report.avgLatencyMs}ms`,
  )
  console.log(`[probe:backend] wrote ${jsonPath} and ${mdPath}`)
  if (report.failedCount > 0) {
    process.exitCode = 1
  }
}
