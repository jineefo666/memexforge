# Agent Execution Kernel Design

Date: 2026-07-27

Status: approved design baseline

Scope: OpenClaude agent execution lifecycle, evidence-based completion, recovery, and cross-client state projection

## 1. Summary

OpenClaude currently distributes execution decisions across `queryLoop`, provider
recovery branches, tool execution, goal evaluation, bridge event translation, and
Flutter-side state inference. This design introduces an `AgentExecutionKernel` as
the single owner of execution lifecycle decisions.

The Kernel does not replace providers, tools, permissions, transcripts, or the
existing SDK surface. It coordinates those capabilities through narrow adapters,
records every state transition in a recoverable journal, and exposes versioned
events that SDK, app-bridge, and Flutter project without independently guessing
execution state.

Migration is incremental:

`P0 baseline → P1 shadow → P2 canary → P3 closed-loop control → P4 end-to-end projection → P5 default-on`.

At every rollout stage, exactly one executor may invoke models or tools for an
execution. Runtime mode is fixed when the execution is created. A rollback affects
new executions only; an active execution never switches engines mid-flight.

## 2. Decision Source And Assumptions

This document formalizes the approved Agent Execution Kernel design captured in
the July 2026 architecture brainstorm. No separate product PRD exists for this
internal runtime migration, so the confirmed design sections and the existing
runtime behavior form the requirement baseline.

Assumptions:

- Node.js `>=22.0.0` remains the installed CLI runtime.
- Bun remains the source build, dependency, script, and test workflow.
- TypeScript strict mode and ESM imports remain mandatory.
- Existing provider, tool, permission, goal, session, and transcript behavior is
  reused through adapters.
- The current `query()` API and public SDK messages remain compatible throughout
  P0-P4.
- Existing session transcripts remain the conversational record. Kernel journal
  files are separate execution records.
- No new Python code or Python dependency is introduced.

## 3. Goals

- Establish one authoritative execution state and one legal transition path.
- Make completion depend on current, required evidence rather than model opinion.
- Prevent duplicate side effects during retry, crash recovery, and rollout.
- Make timeout, retry, repair, fallback, and failure decisions explicit and
  testable.
- Recover safely from journaled execution state without blindly replaying
  non-idempotent actions.
- Project the same execution snapshot and ordered events through SDK, app-bridge,
  and Flutter.
- Prove semantic compatibility with the legacy path before increasing traffic.
- Preserve a bounded rollback path until the Kernel has completed a stable
  default-on window.

## 4. Non-Goals

- Rewriting provider transports or tool implementations.
- Replacing the existing permission system.
- Replacing session transcripts with event sourcing.
- Building a general workflow/DAG engine.
- Requiring a complete plan before the first action; plans remain incrementally
  extensible.
- Adding distributed execution, message queues, or a new database.
- Changing provider tags or routing metadata.
- Allowing Shadow mode to invoke models, tools, verifiers, or external writes.
- Supporting mid-execution migration between legacy and Kernel engines.

## 5. Architectural Decision

### 5.1 Options Considered

| Option | Benefits | Costs and risks | Decision |
| --- | --- | --- | --- |
| Rewrite `queryLoop` in place | Few new files initially | High regression risk, no semantic baseline, difficult rollback | Rejected |
| Add a Kernel beside legacy and migrate by execution | Shadow comparison, safe canary, bounded rollback | Temporary dual decision implementations | Selected |
| Keep lifecycle decisions distributed and add telemetry only | Lowest initial effort | Does not solve recovery, evidence, or state divergence | Rejected |

The selected approach adds a deep `src/executionKernel/` module with one primary
entry point:

```ts
run(
  input: ExecutionInput,
  options: KernelRunOptions,
): AsyncGenerator<KernelEvent, ExecutionResult>
```

The module hides reducer, policy, journal, phase runner, evidence, and recovery
mechanics. Hosts depend on the public contract, not on internal state mutation.

### 5.2 System Context

```mermaid
flowchart TB
  REPL["REPL / CLI"] --> Host["Query host / SDK / App Bridge"]
  Flutter["Flutter Workbench"] <--> Bridge["App Bridge"]
  Bridge <--> Host
  Host --> Kernel["AgentExecutionKernel.run()"]
  Kernel --> Reducer["State reducer"]
  Kernel --> Policy["Policy engine"]
  Kernel --> Journal["Event journal + snapshots"]
  Kernel --> Model["Model adapter"]
  Kernel --> Tool["Tool adapter"]
  Kernel --> Verifier["Verifier adapter"]
  Kernel --> Clock["Clock"]
  Model --> Providers["Existing providers"]
  Tool --> Permissions["Existing permission + tool pipeline"]
  Host --> Transcript["Existing session transcript"]
  Kernel --> Projection["KernelEvent projection"]
  Projection --> Host
  Projection --> Bridge
  Projection --> Flutter
```

Ownership rules:

- Kernel owns lifecycle, phase, attempts, budgets, failures, evidence references,
  and terminal outcome.
- Existing query/provider code owns model transport and message compatibility.
- Existing tool execution owns validation, permission checks, tool invocation,
  and tool result construction.
- Existing goal/evaluator code may supply semantic verification, but cannot
  override deterministic required evidence.
- Transcript storage owns conversation content.
- Journal owns execution state recovery and auditability.
- SDK, app-bridge, and Flutter only project Kernel state.

## 6. Module Boundaries

### 6.1 Public Contract

`src/executionKernel/types.ts` defines versioned, serializable contracts:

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

export type ExecutionInput = {
  executionId: string
  sessionId: string
  requestId?: string
  objective: ExecutionObjective
  mode: ExecutionMode
  createdAt: string
  deadlineAt?: string
}

export type KernelRunOptions = {
  model: ModelAdapter
  tools: ToolAdapter
  verifier: VerifierAdapter
  journal: ExecutionJournal
  clock: KernelClock
  limits: ExecutionLimits
}
```

`mode` is immutable after creation. `executionId`, `sessionId`, event `seq`, and
`stateRevision` are stable correlation fields across every projection layer.

### 6.2 Internal Components

| Component | Responsibility | Must not do |
| --- | --- | --- |
| State reducer | Apply legal events and enforce invariants | Perform I/O or infer policy |
| Phase runner | Drive Plan → Act → Observe → Verify → Repair/Finalize | Mutate state directly |
| Policy engine | Decide retry, repair, wait, fallback, or fail | Parse provider-specific strings |
| Event journal | Append events, flush terminal state, manage snapshots/replay | Store full model streams or secrets |
| Model adapter | Translate legacy provider behavior into stable outcomes | Decide execution completion |
| Tool adapter | Reuse validation/permission/tool execution and describe side-effect semantics | Blindly replay unknown effects |
| Verifier adapter | Run deterministic checks and optional semantic evaluation | Mark completed with missing required evidence |
| Clock | Supply current time, deadlines, and scheduled waits | Use real sleeps in unit tests |

## 7. State Model

### 7.1 ExecutionState

```ts
export type ExecutionState = {
  schemaVersion: 1
  executionId: string
  sessionId: string
  requestId?: string
  revision: number
  effectRevision: number
  lifecycle: ExecutionLifecycle
  phase: ExecutionPhase
  objective: ExecutionObjective
  plan: ExecutionPlan
  evidence: EvidenceRecord[]
  failure?: KernelFailure
  budgets: ExecutionBudgets
  waiting?: WaitingState
  terminal?: ExecutionTerminal
}
```

State areas:

- Identity: execution, session, request, schema version, and revision.
- Objective: user goal, acceptance criteria, and constraints.
- Lifecycle: active, waiting, or terminal.
- Phase: plan, act, observe, verify, repair, or finalize.
- Plan: versioned steps and current cursor; new steps may be appended.
- Evidence: tool results, tests, builds, lint, external receipts, user
  confirmation, and verifier verdicts.
- Failure: normalized error, effect status, and selected recovery strategy.
- Budgets: turn, token, cost, repair, retry, and deadline limits and usage.

### 7.2 PlanStep

Step status follows these legal paths:

```text
pending → running → observed → verified → completed
                    ↘ failed → repairing → running
```

Each step records:

- `attempts`
- `deadlineAt`
- `actions`
- `observations`
- `verificationSpecs`
- `evidenceRefs`

### 7.3 Core Invariants

- Only the reducer changes `ExecutionState`.
- Event `seq` and state `revision` are strictly monotonic.
- A terminal execution never returns to active or waiting.
- `completed` requires `FinalizeGate` success.
- Every tool use must have exactly one paired tool result before completion.
- Required evidence must match the current `effectRevision`.
- An unresolved `effect_unknown` blocks automatic action replay and completion.
- No new action starts after execution deadline or budget exhaustion.
- Only one executor can invoke models or tools for an execution.

## 8. Main Execution Loop

```text
Plan → Act → Observe → Verify
                         ├─ passed → Finalize → completed
                         ├─ incomplete → Plan
                         ├─ recoverable failure → Repair → Plan
                         └─ blocked/fatal → waiting or failed
```

Phase behavior:

1. Plan declares or updates steps and their `VerificationSpec` entries.
2. Act invokes a model or tool through an adapter.
3. Observe converts outputs and external state into structured observations.
4. Verify evaluates required evidence in precedence order.
5. Repair changes the plan or corrective instruction; it does not repeat the
   same action without a policy decision.
6. Finalize runs the completion gate, writes terminal facts, and produces a
   result from state and evidence.

## 9. Evidence And Finalize Gate

### 9.1 Verification Precedence

Higher-priority evidence cannot be overridden by lower-priority judgment:

1. Explicit user acceptance criteria, prohibitions, and required confirmation.
2. Deterministic evidence: tests, builds, type checks, lint, file/artifact state,
   and external receipts.
3. Tool-free, structured LLM semantic evaluation for subjective criteria only.

### 9.2 VerificationSpec And Evidence

```ts
export type VerificationSpec = {
  id: string
  kind: 'command' | 'artifact' | 'state' | 'receipt' | 'user' | 'semantic'
  required: boolean
  scope: string
  timeoutMs: number
  expected: VerificationExpectation
}

export type EvidenceRecord = {
  id: string
  specId: string
  effectRevision: number
  outcome: 'passed' | 'failed' | 'inconclusive'
  producer: string
  durationMs: number
  refs: EvidenceReference[]
  summary: string
}
```

Every side-effecting action increments `effectRevision`. Evidence from an older
revision cannot prove the current state. Verification begins with the narrowest
relevant checks and expands only when repository policy or risk requires it.

### 9.3 FinalizeGate

Completion requires all of the following:

- No pending or running action exists.
- Every tool use has a paired tool result.
- Every required check passed at the current `effectRevision`.
- No unresolved `effect_unknown` exists.
- Every user acceptance criterion is addressed and no prohibition is violated.
- Terminal reason, evidence references, and result are durably journaled.

If optional final-response generation fails, the Kernel emits a deterministic
template from `ExecutionState` and evidence. Model judgment cannot turn missing
or failed required evidence into completion.

## 10. Failure, Timeout, And Retry Policy

### 10.1 Normalized Failure

Adapters translate provider/tool/verifier/journal failures into:

```ts
export type KernelFailure = {
  code: KernelFailureCode
  phase: ExecutionPhase
  retryability: 'never' | 'safe' | 'conditional'
  effect: 'none' | 'confirmed' | 'unknown'
  fingerprint: string
  message: string
}
```

Minimum failure families:

| Family | Codes | Default policy |
| --- | --- | --- |
| User/permission | `cancelled`, `permission_denied`, `permission_timeout` | Cancel, wait, or replan |
| Provider transient | `rate_limited`, `request_timeout`, `unavailable` | Transport retry in adapter, then fallback/fail |
| Context/output | `context_overflow`, `output_truncated` | Compact, reduce output, or bounded continuation |
| Repairable action | `invalid_tool_input`, `tool_not_found`, `command_failed` | Observe then Repair |
| Unknown effect | `tool_timeout`, `transport_lost`, `effect_unknown` | Observe/Verify; no blind replay |
| Verification | `verification_failed`, `evidence_missing` | Repair |
| Budget/kernel | `budget_exhausted`, `invariant_violation`, `journal_corrupt` | Fail closed |

### 10.2 Deadline Hierarchy

- Execution deadline bounds the entire run. Automated tasks must set one;
  interactive sessions may omit it.
- Phase deadline cannot exceed the remaining execution deadline.
- Operation deadline cannot exceed its phase deadline. Existing Bash/tool timeout
  clamps remain authoritative.
- Permission/user waiting is explicit state and does not consume retry budget.
  Existing permission timeout remains 30 seconds unless repository behavior
  changes through a separate decision.

### 10.3 Retry Rules

- One layer retries a given failure. Provider adapters own HTTP/SSE transport
  retry; Kernel owns semantic fallback, repair, and replanning.
- Repeating an action requires all of: recoverable failure, idempotent action or
  confirmed no effect, remaining attempt budget, remaining time, and remaining
  cost/token budget.
- The existing repeated tool-failure threshold of 3 remains the default.
- Retry and wait decisions are events such as `retry_scheduled`,
  `execution_waiting`, `repair_started`, and `execution_failed`.

## 11. Journal, Snapshot, And Recovery

### 11.1 Storage

Execution records are separate from transcript files:

```text
{projectDir}/{sessionId}/executions/{executionId}.jsonl
{projectDir}/{sessionId}/executions/{executionId}.snapshot.json
```

Directory selection reuses the current session project directory logic.

The event envelope is:

```ts
export type KernelEvent = {
  schemaVersion: 1
  executionId: string
  seq: number
  at: string
  phase: ExecutionPhase
  type: KernelEventType
  stateRevision: number
  payload: KernelEventPayload
}
```

Events are append-only. `dispatch` appends and flushes the event before reducing
it into visible state. Phase boundaries and terminal states atomically replace
the snapshot. Startup reads the snapshot and replays only events with a higher
sequence number.

### 11.2 Side-Effect Ordering

For a non-idempotent action:

```text
append + flush action_started
→ invoke action
→ append action_completed or action_failed
```

Terminal events must be flushed before the host reports terminal completion.

### 11.3 Corruption Policy

- An incomplete final JSONL line caused by a crash may be discarded.
- Mid-file corruption, duplicate/decreasing sequence numbers, or sequence gaps
  produce `journal_corrupt`.
- Corrupt files remain in place for diagnosis; recovery fails closed.

### 11.4 Recovery Decisions

| Replayed state | Recovery |
| --- | --- |
| No active action | Continue at the next phase |
| Interrupted model/read-only operation | New attempt within remaining limits |
| `action_started` without completion | Mark `effect_unknown`; Observe/Verify first |
| Waiting for permission/user | Restore waiting and re-present request |
| Interactive execution | Offer Resume or Abort |
| Unattended execution | Continue only under `safe_only` policy |

## 12. SDK, App Bridge, And Flutter Projection

The existing assistant, tool, and result messages remain compatible. Kernel
projection adds:

- `execution_snapshot`
- `execution_event`

Projection fields include `executionId`, `sessionId`, `requestId`, `seq`,
`stateRevision`, `phase`, `lifecycle`, `status`, and a bounded payload.

On reconnect, app-bridge sends the latest snapshot before events with a higher
sequence number. Flutter keeps a reducer per execution, ignores duplicate or old
events, buffers short out-of-order gaps, and requests/reconnects for a fresh
snapshot when a gap cannot be closed.

During migration, existing `turn_timeline` events are projected from Kernel
events. Flutter removes textual/stream lifecycle inference only after all
supported bridge versions emit the new protocol.

Journal and projected events store structured status, summaries, and controlled
references. They do not duplicate full model streams or large tool outputs.
Secrets are redacted at adapter boundaries.

## 13. Rollout Plan And Gates

### P0: Contract And Baseline

- Freeze Kernel types, invariants, failure taxonomy, event schema, and migration
  ADR.
- Capture legacy query fixtures, failure scenarios, terminal outcomes, public
  messages, and tool sequences.
- Make no runtime behavior change.

Exit gate: contract tests and baseline fixtures are stable and reviewable.

### P1: Shadow

- Implement reducer, policy, journal, replay, snapshot, and fake clock.
- Mirror legacy decisions into Kernel events.
- Shadow must not call models, tools, verifiers, or external systems.

Exit gate: undeclared differences between legacy results and Shadow projection
are zero for the fixed corpus.

### P2: Canary

- Extract a single query step and adapters from `queryLoop`.
- Select a small percentage of new executions for Kernel ownership.
- Canary Kernel exclusively owns transition, timeout, retry, model, and tool
  invocation for selected executions.

Exit gate: all safety gates pass; success rate is no more than 2 percentage
points below legacy; p95 latency, tokens, and tool calls each increase no more
than 10%.

### P3: Closed-Loop Control

- Enable structured Plan, Observe, required evidence Verify, Repair, and
  FinalizeGate.
- Reuse existing goal, provider, permission, and tool capabilities.

Exit gate: required-evidence completion violations are zero and recovery corpus
passes.

### P4: End-To-End Projection

- Project snapshots/events through SDK and app-bridge.
- Replace Flutter timeline/session inference with the execution reducer.

Exit gate: duplicate, out-of-order, reconnect snapshot+tail, waiting, failed,
completed, and tool-card scenarios pass end to end.

### P5: Default-On

- Make Kernel the default for new executions.
- Retain a short-lived legacy switch and monitor the stable window.
- Remove legacy decision branches and client inference only after the window.

Exit gate: agreed stable window meets all safety, quality, cost, and provider
gates; rollback drill succeeds for new executions.

### 13.1 Mandatory Safety Gates

The following metrics must always be zero:

- Duplicate side effects.
- Unpaired `tool_result`.
- `completed` without current required evidence.
- State invariant violations.

Additional gates:

- Recoverable journal fixtures replay successfully 100%.
- Every `effect_unknown` fixture stops blind retry and enters Observe/Verify.
- Fixed acceptance corpus passes 100%.
- Canary task success rate is not more than 2 percentage points below legacy.
- Canary p95 latency, token usage, and tool call count are each no more than 10%
  above legacy.

Exceeding a gate stops rollout expansion. It does not switch active executions
to another engine.

## 14. Test Strategy

| Layer | Scenarios | Release condition |
| --- | --- | --- |
| Pure unit | Reducer transitions, failure classification, deadline inheritance, retry budget, evidence freshness, FinalizeGate | Table-driven branches covered with fake clock |
| Contract/persistence | Adapters, append→snapshot→replay, final-line truncation, mid-file corruption | Replayed state identical; corruption fails closed |
| Scenario integration | Rate limit, overflow, invalid input, permission wait, cancel, unknown effect, Verify fail→Repair→pass | State, events, attempts, and effects match |
| Shadow differential | Same fixtures through legacy and Shadow | 100% equality except declared differences |
| SDK/Bridge/Flutter | Dedup, ordering, reconnect, state mapping, tool cards | No text/stream phase inference |
| Provider smoke | Anthropic and OpenAI-compatible; DeepSeek/GLM stream, tool, overflow | Core provider paths do not regress |

## 15. Observability And Privacy

Metrics are keyed by execution mode and provider family:

- terminal outcome and reason
- success rate
- p50/p95 duration
- input/output tokens
- tool call count
- retry and repair count
- duplicate-effect detector
- missing-evidence completion detector
- journal replay and corruption outcome
- event projection gap/reconnect count

Logs never include API keys, tokens, cookies, full prompts, full model output, or
large tool output. Execution IDs are correlation identifiers, not authorization
tokens.

## 16. Compatibility And Rollback

Execution mode is selected once at creation:

```text
off | shadow | canary | on
```

- `off`: legacy owns the execution.
- `shadow`: legacy owns effects; Kernel records and compares only.
- `canary`: Kernel owns the selected execution and all effects.
- `on`: Kernel owns the execution by default.

Changing rollout configuration affects only future executions. An execution that
has begun never switches from legacy to Kernel or Kernel to legacy. Shadow never
writes effects. Canary never runs a parallel legacy executor.

## 17. Risks And Mitigations

| Risk | Mitigation |
| --- | --- |
| Retry multiplication | Assign transport retry to adapters and semantic retry to Kernel |
| Duplicate non-idempotent action after crash | Flush `action_started`; recover as `effect_unknown` |
| Journal volume | Store summaries/references; snapshot at boundaries |
| Divergent legacy and Kernel semantics | Fixed differential corpus and declared difference registry |
| Provider-specific behavior leaks into policy | Normalize errors in adapters |
| Flutter state divergence | Snapshot-first reconnect and sequence-aware reducer |
| Rollout switch causes mixed ownership | Immutable per-execution mode |
| LLM declares false completion | Required deterministic evidence and fail-closed FinalizeGate |

## 18. Decisions Fixed By This Document

- Kernel is introduced beside legacy, not as an in-place rewrite.
- `ExecutionState` is changed only by a reducer consuming journaled events.
- Transcript and Kernel journal remain separate.
- Required evidence is revision-aware and outranks semantic evaluation.
- Non-idempotent unknown effects are never automatically replayed.
- One execution has one effect-producing engine.
- Rollback affects new executions only.
- P0-P5 gates are mandatory; safety metrics have zero tolerance.
