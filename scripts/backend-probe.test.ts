import { describe, expect, test } from 'bun:test'
import {
  renderBackendProbeMarkdown,
  runBackendProbeSuite,
} from './backend-probe.js'

describe('backend-probe', () => {
  test('validates JSON fields, latency SLA, and redacts env secrets', async () => {
    const secret = 'tok_super_secret_987654321'
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === '/health') {
          return Response.json({ status: 'ok', version: '1.0.0' })
        }
        if (url.pathname === '/secret-echo') {
          const auth = req.headers.get('authorization') ?? ''
          if (auth !== `Bearer ${secret}`) {
            return new Response('Unauthorized', { status: 401 })
          }
          return Response.json({ ok: true, echo: auth })
        }
        if (url.pathname === '/mutate' && req.method === 'POST') {
          return Response.json({ created: true }, { status: 201 })
        }
        return new Response('Not Found', { status: 404 })
      },
    })

    try {
      const baseUrl = `http://127.0.0.1:${server.port}`
      const report = await runBackendProbeSuite(
        {
          name: 'Local Test Suite',
          cases: [
            {
              id: 'health',
              name: 'Health check',
              method: 'GET',
              url: `${baseUrl}/health`,
              expectedStatus: 200,
              expectedJsonFields: { status: 'ok', version: '1.0.0' },
              maxLatencyMs: 2000,
            },
            {
              id: 'auth-fail-redacted',
              name: 'Secret redacted on failure',
              method: 'GET',
              url: `${baseUrl}/secret-echo?token={{env:PROBE_TEST_TOKEN}}`,
              headers: { Authorization: 'Bearer {{env:PROBE_TEST_TOKEN}}' },
              expectedStatus: 200,
              expectedJsonFields: { ok: false },
            },
          ],
        },
        {
          env: 'dev',
          envVars: { PROBE_TEST_TOKEN: secret },
        },
      )

      expect(report.totalCases).toBe(2)
      expect(report.passedCount).toBe(1)
      expect(report.failedCount).toBe(1)
      const jsonStr = JSON.stringify(report)
      expect(jsonStr).not.toContain(secret)
      expect(jsonStr).toContain('********')

      const md = renderBackendProbeMarkdown(report)
      expect(md).toContain('后台接口探针报告：Local Test Suite')
      expect(md).not.toContain(secret)

      // prod guardrail blocks mutating POST unless explicitly allowed
      const prodBlocked = await runBackendProbeSuite(
        {
          name: 'Prod Guardrail',
          cases: [
            {
              id: 'prod-post',
              name: 'Mutating POST',
              method: 'POST',
              url: `${baseUrl}/mutate`,
              expectedStatus: 201,
            },
          ],
        },
        { env: 'prod', allowMutations: false },
      )
      expect(prodBlocked.cases[0]?.passed).toBe(false)
      expect(prodBlocked.cases[0]?.error).toContain('PROD_MUTATION_BLOCKED')

      const prodAllowed = await runBackendProbeSuite(
        {
          name: 'Prod Allowed',
          cases: [
            {
              id: 'prod-post',
              name: 'Mutating POST allowed',
              method: 'POST',
              url: `${baseUrl}/mutate`,
              expectedStatus: 201,
            },
          ],
        },
        { env: 'prod', allowMutations: true },
      )
      expect(prodAllowed.cases[0]?.passed).toBe(true)
    } finally {
      server.stop(true)
    }
  })
})
