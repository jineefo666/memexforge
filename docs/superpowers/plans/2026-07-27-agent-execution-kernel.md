# Agent Execution Kernel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Introduce a recoverable, evidence-gated Agent Execution Kernel and migrate new OpenClaude executions from legacy ownership through Shadow, Canary, closed-loop control, end-to-end projection, and default-on rollout.

**Architecture:** Build a deep `src/executionKernel/` module beside the existing `queryLoop`. The Kernel owns lifecycle decisions and journaled state; existing provider, permission, tool, goal, transcript, SDK, app-bridge, and Flutter capabilities remain behind adapters or projection boundaries. Execution mode is immutable and exactly one engine may produce side effects.

**Tech Stack:** TypeScript strict mode, ESM, Zod v4, Bun tests and scripts, Node.js `>=22.0.0`, JSONL plus atomic JSON snapshots, existing OpenClaude SDK/app-bridge, Flutter/Dart reducer and widget tests.

## Global Constraints

- Follow [the approved design](../specs/2026-07-27-agent-execution-kernel-design.md).
- Node.js `>=22.0.0` remains the installed CLI runtime.
- Bun remains the source build, dependency, script, and test workflow.
- Do not add a runtime dependency unless a separate maintainer-approved issue requires it.
- Do not add or expand Python code.
- Preserve the public `query()` and SDK message compatibility through P0-P4.
- Keep transcript storage separate from Kernel journal storage.
- Execution mode is one of `off | shadow | canary | on` and is immutable after creation.
- Shadow never invokes models, tools, verifiers, or external writes.
- Canary has exactly one effect-producing executor; legacy does not run in parallel.
- Rollout configuration changes affect only new executions.
- Duplicate side effects, unpaired tool results, completion without current required evidence, and invariant violations must each remain zero.
- Required evidence must match the current `effectRevision`.
- An unresolved `effect_unknown` prohibits automatic replay and completion.
- API keys, tokens, cookies, full prompts, full model output, and large tool output must not enter Kernel events or logs.
- Use test-driven development for every behavior change.

---

## Delivery Map

| Phase | Tasks | Independently testable result |
| --- | --- | --- |
| P0 Contract and baseline | 1-2 | Versioned contracts, ADR, and frozen legacy fixtures without runtime behavior change |
| P1 Shadow | 3-6 | Reducer, journal/recovery, policy/finalize, and read-only legacy comparison |
| P2 Canary | 7-8 | Shared step adapters and immutable per-execution ownership |
| P3 Closed-loop control | 9 | Plan/Act/Observe/Verify/Repair/Finalize with required evidence |
| P4 End-to-end projection | 10-11 | SDK/app-bridge snapshots/events and Flutter reducer |
| P5 Default-on | 12 | Default Kernel ownership, stable-window gates, rollback drill, legacy deletion criteria |

## File Structure

New runtime files:

```text
src/executionKernel/
  index.ts                  public exports and createAgentExecutionKernel()
  types.ts                  serializable public contracts
  schemas.ts                Zod schemas for persisted/projected contracts
  reducer.ts                pure event-to-state transition function
  invariants.ts             state invariant checks
  clock.ts                  production and fake clock interfaces
  journal.ts                journal interface and dispatch ordering
  fileJournal.ts            JSONL and atomic snapshot implementation
  recovery.ts               replay validation and recovery decisions
  failure.ts                normalized failure taxonomy
  policy.ts                 retry/repair/wait/fallback/fail decisions
  evidence.ts               evidence freshness and precedence
  finalizeGate.ts           deterministic completion gate
  adapters.ts               model/tool/verifier adapter contracts
  legacyAdapters.ts         adapters over current query/tool/goal behavior
  phaseRunner.ts            closed-loop phase orchestration
  shadow.ts                 legacy observation and differential comparison
  rollout.ts                immutable mode selection for new executions
  projection.ts             bounded SDK/bridge projection
  telemetry.ts              rollout and safety metrics
```

Tests live next to the module as `src/executionKernel/*.test.ts`. Cross-boundary
tests stay with their current owners:

```text
src/query/executionKernel.integration.test.ts
src/appBridge/protocol.test.ts
src/appBridge/server.test.ts
app/flutter_openclaude/test/bridge_protocol_test.dart
app/flutter_openclaude/test/workbench_controller_test.dart
```

Do not create every file upfront. Each task creates only the files needed by its
deliverable.

---

## Task 1: P0 Versioned Contracts And Migration ADR

**Files:**

- Create: `src/executionKernel/types.ts`
- Create: `src/executionKernel/schemas.ts`
- Create: `src/executionKernel/index.ts`
- Create: `src/executionKernel/schemas.test.ts`
- Create: `docs/architecture/ADR/ADR-001-agent-execution-kernel.md`

**Interfaces:**

- Produces: `ExecutionMode`, `ExecutionPhase`, `ExecutionState`,
  `KernelEvent`, `ExecutionInput`, `ExecutionResult`, `KernelFailure`,
  `VerificationSpec`, and `EvidenceRecord`.
- Produces: `kernelEventSchema` and `executionSnapshotSchema`.
- Consumes: no runtime implementation.

- [ ] **Step 1: Write failing schema round-trip and rejection tests**

Create `src/executionKernel/schemas.test.ts`:

```ts
import { describe, expect, test } from 'bun:test'
import {
  executionSnapshotSchema,
  kernelEventSchema,
} from './schemas.js'

describe('execution kernel contracts', () => {
  test('round-trips a version 1 event', () => {
    const event = {
      schemaVersion: 1,
      executionId: 'exec-1',
      seq: 1,
      at: '2026-07-27T00:00:00.000Z',
      phase: 'plan',
      type: 'execution_started',
      stateRevision: 1,
      payload: {
        sessionId: 'session-1',
        mode: 'shadow',
      },
    }

    expect(kernelEventSchema.parse(event)).toEqual(event)
  })

  test('rejects an unsupported snapshot version', () => {
    expect(() =>
      executionSnapshotSchema.parse({
        schemaVersion: 2,
        executionId: 'exec-1',
      }),
    ).toThrow()
  })

  test('rejects an invalid execution mode', () => {
    expect(() =>
      kernelEventSchema.parse({
        schemaVersion: 1,
        executionId: 'exec-1',
        seq: 1,
        at: '2026-07-27T00:00:00.000Z',
        phase: 'plan',
        type: 'execution_started',
        stateRevision: 1,
        payload: { sessionId: 'session-1', mode: 'mixed' },
      }),
    ).toThrow()
  })
})
```

- [ ] **Step 2: Run the contract test and verify RED**

Run:

```bash
bun test src/executionKernel/schemas.test.ts
```

Expected: FAIL because `schemas.ts` does not exist.

- [ ] **Step 3: Define the minimum serializable contracts**

In `types.ts`, define discriminated unions with these exact roots:

```ts
export type ExecutionMode = 'off' | 'shadow' | 'canary' | 'on'
export type ExecutionLifecycle = 'active' | 'waiting' | 'terminal'
export type ExecutionPhase =
  | 'plan'
  | 'act'
  | 'observe'
  | 'verify'
  | 'repair'
  | 'finalize'

export type KernelEvent<TPayload = Record<string, unknown>> = {
  schemaVersion: 1
  executionId: string
  seq: number
  at: string
  phase: ExecutionPhase
  type: KernelEventType
  stateRevision: number
  payload: TPayload
}
```

Use Zod schemas as the persistence and projection validation boundary. Infer
schema-compatible leaf types where it avoids duplicate declarations, but keep
the public domain names exported from `types.ts`.

- [ ] **Step 4: Record the migration decision**

Write `ADR-001-agent-execution-kernel.md` with:

- Context: lifecycle decisions are distributed.
- Decision: side-by-side Kernel with per-execution modes.
- Alternatives: in-place rewrite and telemetry-only.
- Consequences: temporary dual decision paths, Shadow corpus, immutable
  ownership, and eventual legacy removal.
- Rollback: only new executions change mode.

- [ ] **Step 5: Run focused validation and verify GREEN**

Run:

```bash
bun test src/executionKernel/schemas.test.ts
bun run typecheck
```

Expected: both commands exit 0.

- [ ] **Step 6: Commit P0 contracts**

```bash
git add src/executionKernel docs/architecture/ADR/ADR-001-agent-execution-kernel.md
git commit -m "feat: define execution kernel contracts"
```

---

## Task 2: P0 Legacy Behavior Corpus

**Files:**

- Create: `src/executionKernel/legacyCorpus.ts`
- Create: `src/executionKernel/legacyCorpus.test.ts`
- Create: `src/executionKernel/fixtures/legacy/`
- Modify: `src/query.ts`

**Interfaces:**

- Produces: `LegacyExecutionTrace` with terminal reason, public message
  fingerprints, ordered tool calls, paired tool results, and provider attempts.
- Produces: `recordLegacyExecutionTrace(event): void`.
- Consumes: existing `query()` events through a test-only recorder hook.

- [ ] **Step 1: Write a failing legacy trace normalization test**

Create `legacyCorpus.test.ts`:

```ts
import { expect, test } from 'bun:test'
import { normalizeLegacyTrace } from './legacyCorpus.js'

test('normalizes volatile ids while preserving public behavior', () => {
  const trace = normalizeLegacyTrace({
    terminalReason: 'end_turn',
    messages: [
      { type: 'assistant', uuid: 'volatile-1', text: 'done' },
      {
        type: 'tool_result',
        uuid: 'volatile-2',
        toolUseId: 'tool-1',
        isError: false,
      },
    ],
    toolCalls: [{ id: 'tool-1', name: 'Read', input: { file_path: 'a.ts' } }],
    providerAttempts: [{ provider: 'anthropic', outcome: 'success' }],
  })

  expect(trace.messages).toEqual([
    { type: 'assistant', text: 'done' },
    { type: 'tool_result', toolUseIndex: 0, isError: false },
  ])
  expect(trace.toolCalls[0]?.name).toBe('Read')
})
```

- [ ] **Step 2: Run the corpus test and verify RED**

Run:

```bash
bun test src/executionKernel/legacyCorpus.test.ts
```

Expected: FAIL because `normalizeLegacyTrace` does not exist.

- [ ] **Step 3: Implement a test-only trace seam**

Add an optional `executionTraceRecorder` dependency to the existing query
dependency object. Default it to a no-op. Record facts at existing branch points;
do not change branch selection or yielded messages.

Normalize:

- UUIDs and timestamps out of comparisons.
- Tool call IDs into stable call indexes.
- Provider names, outcomes, and attempt order.
- Terminal reason and externally visible message content.

- [ ] **Step 4: Capture the fixed baseline scenarios**

Add deterministic fixtures for:

- normal text completion
- one successful tool call
- invalid tool input
- permission denied and permission timeout
- rate limit with provider fallback
- context overflow with compaction
- output truncation with continuation
- user cancellation
- command failure loop threshold
- tool use/result pairing on interruption

Fixtures must use fake providers and tools; they must not access the network or
filesystem outside their test temp directory.

- [ ] **Step 5: Verify no runtime behavior diff**

Run:

```bash
bun test src/executionKernel/legacyCorpus.test.ts
bun test src/query
git diff --check
```

Expected: tests exit 0; only the optional recorder seam changes `query.ts`.

- [ ] **Step 6: Commit the baseline corpus**

```bash
git add src/query.ts src/executionKernel
git commit -m "test: freeze legacy execution behavior"
```

---

## Task 3: P1 Pure Reducer, Invariants, And Fake Clock

**Files:**

- Create: `src/executionKernel/reducer.ts`
- Create: `src/executionKernel/invariants.ts`
- Create: `src/executionKernel/clock.ts`
- Create: `src/executionKernel/reducer.test.ts`
- Modify: `src/executionKernel/index.ts`

**Interfaces:**

- Produces: `createInitialExecutionState(input): ExecutionState`.
- Produces: `reduceExecution(state, event): ExecutionState`.
- Produces: `assertExecutionInvariants(state): void`.
- Produces: `KernelClock`, `SystemKernelClock`, and `FakeKernelClock`.
- Consumes: Task 1 contracts.

- [ ] **Step 1: Write the transition table tests**

Cover:

```ts
const legalTransitions = [
  ['execution_started', 'active', 'plan'],
  ['plan_updated', 'active', 'act'],
  ['action_started', 'active', 'act'],
  ['action_completed', 'active', 'observe'],
  ['verification_started', 'active', 'verify'],
  ['verification_failed', 'active', 'repair'],
  ['repair_started', 'active', 'repair'],
  ['execution_waiting', 'waiting', 'observe'],
  ['execution_completed', 'terminal', 'finalize'],
  ['execution_failed', 'terminal', 'finalize'],
] as const
```

Also test:

- terminal state cannot transition
- duplicate/decreasing `seq` is rejected
- mismatched `stateRevision` is rejected
- `action_started` increments `effectRevision`
- completion rejects pending actions
- completion rejects unresolved unknown effects

- [ ] **Step 2: Run reducer tests and verify RED**

Run:

```bash
bun test src/executionKernel/reducer.test.ts
```

Expected: FAIL because reducer modules do not exist.

- [ ] **Step 3: Implement event-only state mutation**

Keep `reduceExecution` pure:

```ts
export function reduceExecution(
  state: ExecutionState,
  event: KernelEvent,
): ExecutionState {
  assertEventOrder(state, event)
  const next = applyEvent(state, event)
  assertExecutionInvariants(next)
  return next
}
```

No reducer function may read time, environment, filesystem, provider state, or
global configuration.

- [ ] **Step 4: Implement deterministic clocks**

`FakeKernelClock` must support:

```ts
now(): Date
advanceBy(milliseconds: number): void
sleep(milliseconds: number, signal?: AbortSignal): Promise<void>
```

Advancing the clock resolves eligible sleepers without real waiting.

- [ ] **Step 5: Run focused validation**

Run:

```bash
bun test src/executionKernel/reducer.test.ts
bun run typecheck
```

Expected: all tests and type checking pass.

- [ ] **Step 6: Commit reducer and clock**

```bash
git add src/executionKernel
git commit -m "feat: add execution state reducer"
```

---

## Task 4: P1 Journal, Snapshot, Replay, And Recovery

**Files:**

- Create: `src/executionKernel/journal.ts`
- Create: `src/executionKernel/fileJournal.ts`
- Create: `src/executionKernel/recovery.ts`
- Create: `src/executionKernel/journal.test.ts`
- Create: `src/executionKernel/recovery.test.ts`
- Modify: `src/executionKernel/index.ts`

**Interfaces:**

- Produces: `ExecutionJournal.append(event)`, `flush()`, `writeSnapshot(state)`,
  and `load(executionId)`.
- Produces: `dispatch(journal, state, event): Promise<ExecutionState>`.
- Produces: `recoverExecution(loadResult): RecoveryDecision`.
- Consumes: reducer, schemas, and clock.

- [ ] **Step 1: Write failing append/snapshot/replay tests**

Test with `mkdtemp`:

```ts
test('replays snapshot plus higher sequence tail', async () => {
  const journal = await createTestJournal()
  await journal.append(event(1, 'execution_started'))
  await journal.writeSnapshot(stateAt(1))
  await journal.append(event(2, 'plan_updated'))

  const loaded = await journal.load('exec-1')

  expect(loaded.state.revision).toBe(2)
  expect(loaded.events.map(item => item.seq)).toEqual([2])
})
```

Add tests for:

- incomplete final line is ignored
- invalid final complete line fails
- mid-file corruption fails with `journal_corrupt`
- sequence gaps fail with `journal_corrupt`
- atomic snapshot replacement never exposes partial JSON
- terminal dispatch calls `flush()` before returning

- [ ] **Step 2: Run journal tests and verify RED**

Run:

```bash
bun test src/executionKernel/journal.test.ts src/executionKernel/recovery.test.ts
```

Expected: FAIL because journal and recovery modules do not exist.

- [ ] **Step 3: Implement durable dispatch ordering**

Implement:

```ts
export async function dispatch(
  journal: ExecutionJournal,
  state: ExecutionState,
  event: KernelEvent,
): Promise<ExecutionState> {
  await journal.append(event)
  if (isDurabilityBoundary(event)) await journal.flush()
  const next = reduceExecution(state, event)
  if (isSnapshotBoundary(event)) await journal.writeSnapshot(next)
  return next
}
```

`action_started`, `execution_completed`, and `execution_failed` are durability
boundaries. Phase changes and terminal events are snapshot boundaries.

- [ ] **Step 4: Implement recovery classification**

Return one of:

```ts
type RecoveryDecision =
  | { type: 'continue'; phase: ExecutionPhase }
  | { type: 'retry_safe_operation'; attemptId: string }
  | { type: 'observe_unknown_effect'; actionId: string }
  | { type: 'restore_waiting'; waiting: WaitingState }
  | { type: 'require_user_choice'; choices: ['resume', 'abort'] }
  | { type: 'fail'; failure: KernelFailure }
```

An `action_started` without completion always returns
`observe_unknown_effect`; it never returns `retry_safe_operation` without a
subsequent observation proving no effect.

- [ ] **Step 5: Verify persistence behavior**

Run:

```bash
bun test src/executionKernel/journal.test.ts src/executionKernel/recovery.test.ts
bun run typecheck
```

Expected: all commands exit 0.

- [ ] **Step 6: Commit persistence and recovery**

```bash
git add src/executionKernel
git commit -m "feat: journal and recover kernel executions"
```

---

## Task 5: P1 Failure Policy, Evidence, And Finalize Gate

**Files:**

- Create: `src/executionKernel/failure.ts`
- Create: `src/executionKernel/policy.ts`
- Create: `src/executionKernel/evidence.ts`
- Create: `src/executionKernel/finalizeGate.ts`
- Create: `src/executionKernel/policy.test.ts`
- Create: `src/executionKernel/finalizeGate.test.ts`
- Modify: `src/executionKernel/index.ts`

**Interfaces:**

- Produces: `classifyFailure(error, context): KernelFailure`.
- Produces: `decideFailurePolicy(state, failure): PolicyDecision`.
- Produces: `isEvidenceCurrent(state, evidence): boolean`.
- Produces: `evaluateFinalizeGate(state): FinalizeVerdict`.
- Consumes: Task 1 types and Task 3 state.

- [ ] **Step 1: Write table-driven failure-policy tests**

Use this decision table:

```ts
const cases = [
  ['rate_limited', 'none', 'fallback'],
  ['context_overflow', 'none', 'repair'],
  ['invalid_tool_input', 'none', 'repair'],
  ['permission_timeout', 'none', 'wait'],
  ['tool_timeout', 'unknown', 'observe'],
  ['verification_failed', 'none', 'repair'],
  ['budget_exhausted', 'none', 'fail'],
  ['journal_corrupt', 'none', 'fail'],
] as const
```

Assert that an idempotent safe failure can retry only while attempts, deadline,
and budget remain. Assert that provider transport attempts do not multiply
Kernel semantic attempts.

- [ ] **Step 2: Write FinalizeGate tests**

Test every blocking condition independently:

```ts
test('blocks stale required evidence', () => {
  const state = stateWith({
    effectRevision: 2,
    evidence: [passedEvidence({ required: true, effectRevision: 1 })],
  })

  expect(evaluateFinalizeGate(state)).toEqual({
    allowed: false,
    reasons: ['required_evidence_stale'],
  })
})
```

Also cover pending action, unpaired tool result, unresolved unknown effect,
failed required evidence, missing acceptance criterion, and successful gate.

- [ ] **Step 3: Run policy and gate tests and verify RED**

Run:

```bash
bun test src/executionKernel/policy.test.ts src/executionKernel/finalizeGate.test.ts
```

Expected: FAIL because policy/evidence modules do not exist.

- [ ] **Step 4: Implement explicit failure and evidence decisions**

Policy input must be structured. Provider-specific string inspection belongs in
the adapter classifier, not in `policy.ts`.

Evidence precedence is:

```text
user acceptance > deterministic evidence > semantic evaluation
```

Return all FinalizeGate reasons in stable order so tests and projections do not
depend on incidental map ordering.

- [ ] **Step 5: Run focused and type validation**

Run:

```bash
bun test src/executionKernel/policy.test.ts src/executionKernel/finalizeGate.test.ts
bun run typecheck
```

Expected: all commands exit 0.

- [ ] **Step 6: Commit policy and completion gate**

```bash
git add src/executionKernel
git commit -m "feat: enforce kernel completion evidence"
```

---

## Task 6: P1 Read-Only Shadow And Differential Harness

**Files:**

- Create: `src/executionKernel/shadow.ts`
- Create: `src/executionKernel/shadow.test.ts`
- Create: `src/executionKernel/differential.test.ts`
- Modify: `src/query.ts`
- Modify: `src/executionKernel/index.ts`

**Interfaces:**

- Produces: `ShadowExecutionObserver`.
- Produces: `compareLegacyAndShadow(legacy, shadow): ExecutionDifference[]`.
- Consumes: legacy trace corpus, reducer, policy, and journal.
- Shadow side-effect interfaces are typed as `never` and receive no production
  model/tool/verifier implementations.

- [ ] **Step 1: Write a test proving Shadow cannot produce effects**

```ts
test('shadow consumes legacy facts without effect adapters', async () => {
  const shadow = createShadowExecutionObserver({
    journal: new MemoryExecutionJournal(),
    clock: new FakeKernelClock('2026-07-27T00:00:00.000Z'),
  })

  await shadow.observe(legacyFact({ type: 'tool_started', toolName: 'Read' }))
  await shadow.observe(legacyFact({ type: 'tool_completed', toolName: 'Read' }))

  expect(shadow.snapshot().plan.steps[0]?.status).toBe('observed')
})
```

The `createShadowExecutionObserver` options type must not contain model, tool,
verifier, fetch, or arbitrary callback fields.

- [ ] **Step 2: Write differential corpus tests**

For every Task 2 fixture, compare:

- terminal status and reason
- ordered tool names
- tool result pairing
- public message fingerprints
- provider attempt outcomes

Store intentional differences in a version-controlled
`declaredExecutionDifferences` array with a reason and expiry phase. An empty
array is preferred; undeclared differences fail.

- [ ] **Step 3: Run Shadow tests and verify RED**

Run:

```bash
bun test src/executionKernel/shadow.test.ts src/executionKernel/differential.test.ts
```

Expected: FAIL because Shadow modules do not exist.

- [ ] **Step 4: Feed Shadow from legacy branch facts**

Add the observer behind an explicit `shadow` mode. It may append local Kernel
journal events and metrics. It must not change legacy branches, yielded messages,
provider selection, tool invocation, permission requests, or terminal outcome.

- [ ] **Step 5: Verify P1 exit gate**

Run:

```bash
bun test src/executionKernel
bun test src/query
bun run typecheck
```

Expected: all commands exit 0 and differential tests report zero undeclared
differences.

- [ ] **Step 6: Commit Shadow mode**

```bash
git add src/query.ts src/executionKernel
git commit -m "feat: observe legacy execution in shadow mode"
```

---

## Task 7: P2 Extract One Query Step And Legacy Adapters

**Files:**

- Create: `src/executionKernel/adapters.ts`
- Create: `src/executionKernel/legacyAdapters.ts`
- Create: `src/executionKernel/legacyAdapters.test.ts`
- Create: `src/query/queryStep.ts`
- Create: `src/query/queryStep.test.ts`
- Modify: `src/query.ts`
- Modify: `src/services/tools/toolExecution.ts`

**Interfaces:**

- Produces: `runQueryStep(input, dependencies): Promise<QueryStepResult>`.
- Produces: `ModelAdapter.run(request)`.
- Produces: `ToolAdapter.run(action)` and `ToolAdapter.observe(action)`.
- Produces: `VerifierAdapter.verify(spec)`.
- Consumes: existing provider query, permission, and
  `checkPermissionsAndCallTool` behavior.

- [ ] **Step 1: Write query-step characterization tests**

Cover:

```ts
type QueryStepResult =
  | { type: 'model_completed'; messages: Message[]; stopReason: string }
  | { type: 'tools_requested'; messages: Message[]; tools: ToolAction[] }
  | { type: 'recoverable_failure'; failure: KernelFailure }
  | { type: 'terminal_failure'; failure: KernelFailure }
```

Assert that the extracted step produces the same messages and transitions as the
legacy loop for text completion, tool request, rate limit, overflow, and
truncation fixtures.

- [ ] **Step 2: Run query-step tests and verify RED**

Run:

```bash
bun test src/query/queryStep.test.ts src/executionKernel/legacyAdapters.test.ts
```

Expected: FAIL because query step and adapters do not exist.

- [ ] **Step 3: Extract without changing loop ownership**

Move one loop iteration's model-call/result classification behind
`runQueryStep`. Keep continuation branch selection in legacy `queryLoop` during
this task. Replace the inlined block with the new function and keep all existing
query tests green.

- [ ] **Step 4: Wrap existing tool pipeline**

Expose the minimum internal seam needed for `ToolAdapter` to call the existing
validation → permission → invocation → result path. Do not duplicate validation
or permission logic.

Classify tool side effects:

```ts
type ActionEffect = 'read_only' | 'idempotent' | 'non_idempotent'
```

Default unknown tools to `non_idempotent`.

- [ ] **Step 5: Verify semantic equivalence**

Run:

```bash
bun test src/query/queryStep.test.ts src/executionKernel/legacyAdapters.test.ts
bun test src/query
bun run typecheck
```

Expected: all commands exit 0; legacy corpus is unchanged.

- [ ] **Step 6: Commit the shared step seam**

```bash
git add src/query.ts src/query src/services/tools/toolExecution.ts src/executionKernel
git commit -m "refactor: extract kernel query step adapters"
```

---

## Task 8: P2 Immutable Canary Ownership And Rollout Gates

**Files:**

- Create: `src/executionKernel/rollout.ts`
- Create: `src/executionKernel/telemetry.ts`
- Create: `src/executionKernel/rollout.test.ts`
- Create: `src/query/executionKernel.integration.test.ts`
- Modify: `src/query.ts`
- Modify: `src/query/config.ts`

**Interfaces:**

- Produces: `selectExecutionMode(config, identity): ExecutionMode`.
- Produces: `ExecutionOwnership` fixed at query creation.
- Produces: `recordKernelMetric(metric)`.
- Consumes: Shadow observer and Task 7 adapters.

- [ ] **Step 1: Write deterministic rollout tests**

```ts
test('mode remains fixed after rollout configuration changes', () => {
  const ownership = createExecutionOwnership({
    executionId: 'exec-1',
    mode: 'canary',
  })
  setTestRolloutMode('off')
  expect(ownership.mode).toBe('canary')
})

test('canary selects exactly one effect executor', () => {
  expect(executorsForMode('canary')).toEqual({
    legacy: 'disabled',
    kernel: 'owner',
  })
})
```

Also prove Shadow selects legacy as owner and Kernel as observer only.

- [ ] **Step 2: Write Canary integration tests**

Use fake model and tool adapters. Assert:

- model adapter called exactly once
- side-effecting tool adapter called exactly once
- legacy effect executor not called
- mode change after start does not change ownership
- cancellation terminates only the owner
- failure does not fall through to legacy mid-execution

- [ ] **Step 3: Run Canary tests and verify RED**

Run:

```bash
bun test src/executionKernel/rollout.test.ts src/query/executionKernel.integration.test.ts
```

Expected: FAIL because rollout ownership is not implemented.

- [ ] **Step 4: Add explicit rollout configuration**

Support:

```ts
type KernelRolloutConfig = {
  mode: ExecutionMode
  canaryPercent: number
  seed: string
}
```

Validate `canaryPercent` from 0 through 100. Selection must be deterministic for
an `executionId` and seed. Secrets and user prompt content must not participate
in hashing.

- [ ] **Step 5: Add gate metrics**

Record per mode/provider:

- terminal outcome
- duration
- token usage
- tool call count
- retry and repair count
- duplicate side-effect detection
- missing-evidence completion
- invariant violation

Metric recording failure must not alter execution outcome.

- [ ] **Step 6: Verify P2 safety behavior**

Run:

```bash
bun test src/executionKernel src/query/executionKernel.integration.test.ts
bun run test:provider
bun run typecheck
```

Expected: all commands exit 0; effect-call counts are exactly one.

- [ ] **Step 7: Commit Canary ownership**

```bash
git add src/query/config.ts src/query.ts src/query/executionKernel.integration.test.ts src/executionKernel
git commit -m "feat: canary kernel execution ownership"
```

---

## Task 9: P3 Closed-Loop Phase Runner

**Files:**

- Create: `src/executionKernel/phaseRunner.ts`
- Create: `src/executionKernel/phaseRunner.test.ts`
- Modify: `src/executionKernel/index.ts`
- Modify: `src/executionKernel/legacyAdapters.ts`
- Modify: `src/services/goal/evaluator.ts`

**Interfaces:**

- Produces: `AgentExecutionKernel.run(input, options)`.
- Produces ordered `KernelEvent` values and terminal `ExecutionResult`.
- Consumes: adapters, reducer, journal, policy, evidence, and FinalizeGate.

- [ ] **Step 1: Write the successful closed-loop test**

```ts
test('runs Plan Act Observe Verify Finalize', async () => {
  const harness = createKernelHarness({
    modelResults: [planWithOneTool(), finalCandidate()],
    toolResults: [successfulToolResult()],
    verificationResults: [passedRequiredEvidence()],
  })

  const result = await collectKernelRun(harness.kernel.run(harness.input, harness.options))

  expect(result.events.map(event => event.phase)).toEqual([
    'plan',
    'act',
    'observe',
    'verify',
    'finalize',
  ])
  expect(result.terminal.status).toBe('completed')
})
```

- [ ] **Step 2: Write failure and recovery scenario tests**

Cover:

- Verify fail → Repair → Plan → pass
- missing required evidence never completes
- semantic verifier pass cannot override deterministic failure
- repeated fingerprint reaches threshold 3 and stops
- permission wait does not consume retry budget
- deadline inheritance uses fake clock
- unknown side effect enters Observe/Verify and is not replayed
- exhausted repair budget fails closed
- optional final-response model failure emits deterministic result

- [ ] **Step 3: Run phase-runner tests and verify RED**

Run:

```bash
bun test src/executionKernel/phaseRunner.test.ts
```

Expected: FAIL because the phase runner does not exist.

- [ ] **Step 4: Implement the event-driven loop**

The loop structure must remain explicit:

```ts
while (state.lifecycle !== 'terminal') {
  const decision = await decideNextPhase(state, options)
  for (const event of await executePhase(decision, state, options)) {
    state = await dispatch(options.journal, state, event)
    yield event
  }
}
return state.terminal.result
```

`executePhase` returns events. It does not mutate state. All adapter failures
pass through normalization and policy before another action is scheduled.

- [ ] **Step 5: Reuse goal evaluation as lowest-priority evidence**

Adapt `src/services/goal/evaluator.ts` to return semantic evidence compatible
with `VerifierAdapter`. Keep the existing goal behavior for legacy callers.
Ensure it has no tools and cannot override failed/missing deterministic required
evidence.

- [ ] **Step 6: Verify P3 exit behavior**

Run:

```bash
bun test src/executionKernel
bun test src/services/goal
bun test src/query/executionKernel.integration.test.ts
bun run typecheck
```

Expected: all commands exit 0; FinalizeGate violation metrics remain zero.

- [ ] **Step 7: Commit closed-loop execution**

```bash
git add src/executionKernel src/services/goal/evaluator.ts
git commit -m "feat: run evidence-gated kernel loop"
```

---

## Task 10: P4 SDK And App Bridge Projection

**Files:**

- Create: `src/executionKernel/projection.ts`
- Create: `src/executionKernel/projection.test.ts`
- Modify: `src/entrypoints/sdk/shared.ts`
- Modify: `src/entrypoints/sdk/coreSchemas.ts`
- Regenerate: `src/entrypoints/sdk/coreTypes.generated.ts`
- Use: `scripts/generate-sdk-types.ts`
- Modify: `src/appBridge/protocol.ts`
- Modify: `src/appBridge/protocol.test.ts`
- Modify: `src/appBridge/server.ts`
- Modify: `src/appBridge/server.test.ts`

**Interfaces:**

- Produces SDK events `execution_snapshot` and `execution_event`.
- Produces bridge server messages with the same names.
- Consumes bounded Kernel snapshots/events.

- [ ] **Step 1: Write projection redaction and size tests**

```ts
test('projects bounded events without secrets or large output', () => {
  const projected = projectKernelEvent(
    kernelEvent({
      payload: {
        apiKey: 'sk-secret',
        output: 'x'.repeat(100_000),
        summary: 'command passed',
      },
    }),
  )

  expect(JSON.stringify(projected)).not.toContain('sk-secret')
  expect(JSON.stringify(projected).length).toBeLessThan(16_384)
  expect(projected.payload.summary).toBe('command passed')
})
```

- [ ] **Step 2: Write protocol contract tests**

Assert SDK and app-bridge parse:

```ts
{
  type: 'execution_event',
  executionId: 'exec-1',
  sessionId: 'session-1',
  seq: 4,
  stateRevision: 4,
  phase: 'verify',
  lifecycle: 'active',
  status: 'running',
  payload: { verificationSpecId: 'typecheck' }
}
```

Assert a reconnect sends one latest snapshot followed only by events with
`seq > snapshot.seq`.

- [ ] **Step 3: Run projection and protocol tests and verify RED**

Run:

```bash
bun test src/executionKernel/projection.test.ts src/appBridge/protocol.test.ts src/appBridge/server.test.ts
```

Expected: FAIL because projection message types do not exist.

- [ ] **Step 4: Add generated SDK contracts through their source**

Update the owning source schema and regenerate public types. Do not manually
edit generated types without running the repository generator. Preserve all
existing SDK event variants.

- [ ] **Step 5: Implement snapshot-first bridge reconnect**

Track the latest bounded execution snapshot and a bounded tail per connected
session. On reconnect/resubscribe:

```text
send latest snapshot
send events where event.seq > snapshot.seq
continue live ordered events
```

If no snapshot exists, send the retained ordered tail from sequence 1.

- [ ] **Step 6: Verify P4 server boundary**

Run:

```bash
bun test src/executionKernel/projection.test.ts src/appBridge/protocol.test.ts src/appBridge/server.test.ts
bun run typecheck
bun run typecheck:type-tests
```

Expected: all commands exit 0.

- [ ] **Step 7: Commit SDK and bridge projection**

```bash
git add src/executionKernel src/entrypoints src/appBridge
git commit -m "feat: project kernel execution events"
```

---

## Task 11: P4 Flutter Execution Reducer And UI Migration

**Files:**

- Modify: `app/flutter_openclaude/lib/bridge/bridge_protocol.dart`
- Modify: `app/flutter_openclaude/lib/workbench/workbench_models.dart`
- Create: `app/flutter_openclaude/lib/workbench/execution_reducer.dart`
- Modify: `app/flutter_openclaude/lib/workbench/workbench_controller.dart`
- Modify: `app/flutter_openclaude/lib/workbench/workbench_shell.dart`
- Modify: `app/flutter_openclaude/test/bridge_protocol_test.dart`
- Create: `app/flutter_openclaude/test/execution_reducer_test.dart`
- Modify: `app/flutter_openclaude/test/workbench_controller_test.dart`
- Modify: `app/flutter_openclaude/test/workbench_shell_test.dart`

**Interfaces:**

- Produces: `BridgeExecutionSnapshot` and `BridgeExecutionEvent`.
- Produces: `ExecutionProjectionState reduceExecutionProjection(...)`.
- Consumes: Task 10 bridge messages.

- [ ] **Step 1: Write Dart protocol parsing tests**

Parse snapshot and event JSON and assert execution ID, sequence, revision, phase,
lifecycle, status, and bounded payload.

- [ ] **Step 2: Write reducer ordering tests**

Cover:

- duplicate event ignored
- older event ignored
- next sequence applied
- short out-of-order gap buffered and drained
- snapshot replaces projection and drops events at/below snapshot sequence
- unresolved gap marks projection as needing a fresh snapshot
- terminal state maps to completed/failed without text inspection

- [ ] **Step 3: Run Flutter tests and verify RED**

From `app/flutter_openclaude`, run:

```bash
flutter test test/bridge_protocol_test.dart test/execution_reducer_test.dart test/workbench_controller_test.dart
```

Expected: FAIL because execution projection models and reducer do not exist.

- [ ] **Step 4: Implement the pure Flutter reducer**

Keep the reducer independent of widgets and WebSocket:

```dart
ExecutionProjectionState reduceExecutionProjection(
  ExecutionProjectionState state,
  BridgeExecutionEnvelope envelope,
)
```

The controller owns one projection per execution and derives session status,
timeline entries, verification state, and tool-card state from it.

- [ ] **Step 5: Keep compatibility fallback during migration**

Use legacy `turn_timeline` inference only when the connected bridge has not
emitted Kernel projection capability. Once a session receives its first
execution snapshot/event, do not merge legacy inferred phase changes into that
execution.

- [ ] **Step 6: Verify Flutter behavior**

From `app/flutter_openclaude`, run:

```bash
dart format --output=none --set-exit-if-changed lib test
flutter analyze
flutter test
```

Expected: all commands exit 0.

- [ ] **Step 7: Commit Flutter projection**

```bash
git add app/flutter_openclaude
git commit -m "feat: project kernel state in workbench"
```

---

## Task 12: P5 Default-On, Stable Window, Rollback Drill, And Legacy Exit

**Files:**

- Create: `scripts/kernel-rollout-report.ts`
- Create: `scripts/kernel-rollout-report.test.ts`
- Create: `scripts/kernel-rollback-drill.ts`
- Create: `scripts/kernel-rollback-drill.test.ts`
- Modify: `package.json`
- Modify: `src/query/config.ts`
- Modify: `src/query.ts`
- Modify: `docs/agent-execution-kernel-operations.md`
- Modify: `docs/superpowers/specs/2026-07-27-agent-execution-kernel-design.md`

**Interfaces:**

- Produces: `bun run kernel:rollout-report`.
- Produces: `bun run kernel:rollback-drill`.
- Consumes: aggregated execution metrics without prompts, secrets, or full
  outputs.

- [ ] **Step 1: Write rollout-gate report tests**

```ts
test('fails when canary p95 latency exceeds the 10 percent gate', () => {
  const report = evaluateRollout({
    fixedCorpusPassRate: 1,
    legacySuccessRate: 0.96,
    canarySuccessRate: 0.95,
    legacyP95Ms: 1000,
    canaryP95Ms: 1110,
    legacyP95Tokens: 1000,
    canaryP95Tokens: 1050,
    legacyP95ToolCalls: 4,
    canaryP95ToolCalls: 4,
    duplicateEffects: 0,
    unpairedToolResults: 0,
    missingEvidenceCompletions: 0,
    invariantViolations: 0,
  })

  expect(report.allowed).toBe(false)
  expect(report.failedGates).toContain('p95_latency')
})
```

Also test:

- each zero-tolerance metric blocks at value 1
- fixed corpus requires exactly 100%
- success rate may be at most 2 percentage points below legacy
- tokens and tool calls may be at most 10% above legacy
- all thresholds at their boundary pass

- [ ] **Step 2: Write rollback drill tests**

Prove:

- changing default from `on` to `off` selects legacy for the next execution
- an active `on` execution remains Kernel-owned
- no active execution receives an engine-switch event
- no action executes twice during the drill

- [ ] **Step 3: Run rollout tests and verify RED**

Run:

```bash
bun test scripts/kernel-rollout-report.test.ts scripts/kernel-rollback-drill.test.ts
```

Expected: FAIL because rollout scripts do not exist.

- [ ] **Step 4: Implement reports and package scripts**

Add:

```json
{
  "scripts": {
    "kernel:rollout-report": "bun scripts/kernel-rollout-report.ts",
    "kernel:rollback-drill": "bun scripts/kernel-rollback-drill.ts"
  }
}
```

The report exits nonzero when a gate fails and prints metric names plus aggregate
values only. The rollback drill uses fake adapters and never contacts a real
provider or tool.

- [ ] **Step 5: Document the operational runbook**

Create `docs/agent-execution-kernel-operations.md` with:

- mode configuration and immutable ownership
- Shadow/Canary expansion procedure
- exact gate definitions
- how to stop expansion
- rollback for new executions
- active-execution handling
- journal diagnosis and privacy constraints
- provider smoke commands
- criteria for deleting legacy branches

- [ ] **Step 6: Switch default only after the stable window**

Before changing the default, archive a rollout report proving:

- zero safety violations
- fixed corpus 100%
- canary success within 2 percentage points of legacy
- p95 latency, tokens, and tool calls each within 10%
- journal recovery corpus 100%
- Anthropic/OpenAI-compatible, DeepSeek, and GLM smoke paths pass
- rollback drill passes

If any gate fails, keep the current default and stop expansion. Do not weaken the
threshold in this implementation task.

- [ ] **Step 7: Remove legacy only after default-on acceptance**

Delete legacy decision branches and Flutter inference in a separate commit after
the documented stable window. Preserve compatibility message parsing for the
minimum supported bridge version. The deletion commit must show that no
production configuration selects `off`.

- [ ] **Step 8: Run final repository verification**

Run:

```bash
bun run build
bun run smoke
bun run check
bun run typecheck
bun run typecheck:type-tests
bun test src/executionKernel src/query src/appBridge scripts/kernel-rollout-report.test.ts scripts/kernel-rollback-drill.test.ts
bun run test:provider
bun run test:provider-recommendation
bun run doctor:runtime
bun run security:pr-scan
```

From `app/flutter_openclaude`, run:

```bash
dart format --output=none --set-exit-if-changed lib test
flutter analyze
flutter test
```

Expected: every command exits 0.

- [ ] **Step 9: Commit default-on operations**

```bash
git add package.json scripts src/query/config.ts src/query.ts docs app/flutter_openclaude
git commit -m "feat: enable execution kernel by default"
```

---

## Phase Gates

Do not begin the next phase until the current phase gate is recorded:

| Phase | Required evidence |
| --- | --- |
| P0 | Contract/type checks pass; fixed legacy corpus committed; no runtime behavior diff |
| P1 | Reducer/journal/policy tests pass; Shadow has zero undeclared differences and no effect adapter access |
| P2 | Canary executes each model/tool action exactly once; no mid-execution fallback to legacy; provider tests pass |
| P3 | Completion requires current evidence; all repair/recovery fixtures pass; zero missing-evidence completion |
| P4 | Snapshot/event ordering and reconnect pass across SDK, bridge, and Flutter; UI stops phase inference for projected executions |
| P5 | Stable-window quality/cost/safety gates and rollback drill pass before default change or legacy deletion |

## Review Checkpoints

Request architecture and correctness review after:

1. Task 1: contracts and ADR.
2. Task 4: journal durability and recovery.
3. Task 6: Shadow safety and differential results.
4. Task 8: Canary single-owner proof.
5. Task 9: FinalizeGate and closed-loop behavior.
6. Task 11: cross-client sequence/reconnect behavior.
7. Task 12: default-on evidence and legacy deletion proposal.
