import { describe, expect, test } from 'bun:test'
import {
  evaluateContextSuites,
  loadContextEvalSuites,
} from './eval-context-suites.js'

describe('eval context suites (M1-M4 full thresholds)', () => {
  test('loads >= 30 valid cases across all 4 suites and meets all 6 quantitative thresholds', async () => {
    const cases = await loadContextEvalSuites('eval/suites')
    expect(cases.length).toBeGreaterThanOrEqual(30)

    const report = await evaluateContextSuites(cases)
    expect(Object.keys(report.suiteCounts).sort()).toEqual([
      'hybrid-retrieval',
      'long-context-constraints',
      'multimodal-linking',
      'zh-anaphora',
    ])
    expect(report.metrics.zhPruningRecall).toBeGreaterThan(0.85)
    expect(report.metrics.staticPrefixCacheHitRate).toBeGreaterThan(0.7)
    expect(report.metrics.deduplicatedLineCount).toBeGreaterThanOrEqual(4)
    expect(report.metrics.passiveEvidenceCapEnforced).toBe(true)
    expect(report.metrics.constraintRetention).toBeGreaterThanOrEqual(0.95)
    expect(report.metrics.hybridMrrAt5).toBeGreaterThanOrEqual(0.85)
    expect(report.metrics.decisionOverrideAccuracy).toBeGreaterThanOrEqual(0.95)
    expect(report.metrics.crossModalAccuracy).toBeGreaterThanOrEqual(0.88)
  })
})
