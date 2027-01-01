import '../bridge/bridge_protocol.dart';

/// Projection of one execution, rebuilt from bridge messages.
///
/// The reducer is deliberately free of widgets and WebSocket concerns: given
/// the same ordered messages it always produces the same state, which is what
/// makes reconnect behaviour testable without a running bridge.
///
/// Ordering rules, all of them consequences of one idea — the client never
/// guesses:
///
///   * A duplicate or older event is ignored outright.
///   * The next event in sequence is applied.
///   * A short forward gap is buffered, in case the missing events are merely
///     out of order, and drained once they arrive.
///   * A gap that cannot be closed marks the projection [needsSnapshot]; the
///     client asks for a fresh snapshot instead of rendering a hole.
///   * A snapshot replaces the projection and drops everything at or below its
///     sequence.
class ExecutionProjectionState {
  const ExecutionProjectionState({
    this.executionId = '',
    this.seq = 0,
    this.stateRevision = 0,
    this.phase = '',
    this.lifecycle = '',
    this.status = '',
    this.objective = '',
    this.steps = const <BridgeExecutionStep>[],
    this.terminalReason,
    this.needsSnapshot = false,
    this.buffered = const <int, BridgeExecutionEvent>{},
  });

  final String executionId;
  final int seq;
  final int stateRevision;
  final String phase;
  final String lifecycle;
  final String status;
  final String objective;
  final List<BridgeExecutionStep> steps;
  final String? terminalReason;

  /// The projection has a gap it cannot close on its own.
  final bool needsSnapshot;

  /// Events that arrived ahead of their turn, keyed by sequence.
  final Map<int, BridgeExecutionEvent> buffered;

  bool get isTerminal => lifecycle == 'terminal';

  /// Terminal state is read from [status], never inferred from text.
  bool get isCompleted => status == 'completed';
  bool get isFailed => status == 'failed' || status == 'cancelled';

  ExecutionProjectionState copyWith({
    String? executionId,
    int? seq,
    int? stateRevision,
    String? phase,
    String? lifecycle,
    String? status,
    String? objective,
    List<BridgeExecutionStep>? steps,
    String? terminalReason,
    bool? needsSnapshot,
    Map<int, BridgeExecutionEvent>? buffered,
  }) {
    return ExecutionProjectionState(
      executionId: executionId ?? this.executionId,
      seq: seq ?? this.seq,
      stateRevision: stateRevision ?? this.stateRevision,
      phase: phase ?? this.phase,
      lifecycle: lifecycle ?? this.lifecycle,
      status: status ?? this.status,
      objective: objective ?? this.objective,
      steps: steps ?? this.steps,
      terminalReason: terminalReason ?? this.terminalReason,
      needsSnapshot: needsSnapshot ?? this.needsSnapshot,
      buffered: buffered ?? this.buffered,
    );
  }
}

/// How far ahead an out-of-order event may sit before the projection gives up
/// and asks for a snapshot.
const int kExecutionGapTolerance = 8;

ExecutionProjectionState reduceExecutionProjection(
  ExecutionProjectionState state,
  BridgeServerMessage envelope,
) {
  if (envelope is BridgeExecutionSnapshot) {
    return ExecutionProjectionState(
      executionId: envelope.executionId,
      seq: envelope.seq,
      stateRevision: envelope.stateRevision,
      phase: envelope.phase,
      lifecycle: envelope.lifecycle,
      status: envelope.status,
      objective: envelope.objective,
      steps: envelope.steps,
      terminalReason: envelope.terminalReason,
      // A snapshot answers every open question, including any earlier gap.
      needsSnapshot: false,
      buffered: <int, BridgeExecutionEvent>{
        for (final entry in state.buffered.entries)
          if (entry.key > envelope.seq) entry.key: entry.value,
      },
    );
  }

  if (envelope is! BridgeExecutionEvent) return state;

  // An event for a different execution belongs to a different projection.
  if (state.executionId.isNotEmpty &&
      envelope.executionId != state.executionId) {
    return state;
  }

  if (envelope.seq <= state.seq) return state;

  if (envelope.seq > state.seq + 1) {
    final buffered = <int, BridgeExecutionEvent>{
      ...state.buffered,
      envelope.seq: envelope,
    };
    final tooFarAhead = envelope.seq - state.seq > kExecutionGapTolerance;
    return state.copyWith(buffered: buffered, needsSnapshot: tooFarAhead);
  }

  var next = _apply(state, envelope);

  // Drain whatever the gap was holding back.
  var buffered = Map<int, BridgeExecutionEvent>.from(state.buffered);
  while (buffered.containsKey(next.seq + 1)) {
    final pending = buffered.remove(next.seq + 1)!;
    next = _apply(next, pending);
  }
  return next.copyWith(buffered: buffered);
}

ExecutionProjectionState _apply(
  ExecutionProjectionState state,
  BridgeExecutionEvent event,
) {
  return state.copyWith(
    executionId: state.executionId.isEmpty
        ? event.executionId
        : state.executionId,
    seq: event.seq,
    stateRevision: event.stateRevision,
    phase: event.phase,
    lifecycle: event.lifecycle,
    status: event.status,
    needsSnapshot: false,
  );
}
