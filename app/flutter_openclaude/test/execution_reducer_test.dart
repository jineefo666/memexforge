import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_openclaude/bridge/bridge_protocol.dart';
import 'package:flutter_openclaude/workbench/execution_reducer.dart';

BridgeExecutionEvent event(
  int seq, {
  String phase = 'act',
  String lifecycle = 'active',
  String status = 'running',
  String executionId = 'exec-1',
}) {
  return BridgeExecutionEvent(
    executionId: executionId,
    seq: seq,
    stateRevision: seq,
    phase: phase,
    lifecycle: lifecycle,
    status: status,
    eventType: 'action_started',
    at: '2026-07-27T00:00:00.000Z',
  );
}

BridgeExecutionSnapshot snapshot(int seq) {
  return BridgeExecutionSnapshot(
    executionId: 'exec-1',
    sessionId: 'session-1',
    seq: seq,
    stateRevision: seq,
    effectRevision: 1,
    phase: 'verify',
    lifecycle: 'active',
    status: 'running',
    objective: 'do it',
    steps: const [
      BridgeExecutionStep(
        id: 'step-1',
        description: 'run the tool',
        status: 'observed',
        toolNames: ['Write'],
      ),
    ],
  );
}

ExecutionProjectionState reduceAll(
  Iterable<BridgeServerMessage> messages, [
  ExecutionProjectionState? from,
]) {
  var state = from ?? const ExecutionProjectionState();
  for (final message in messages) {
    state = reduceExecutionProjection(state, message);
  }
  return state;
}

void main() {
  group('bridge execution message parsing', () {
    test('parses an execution_event', () {
      final decoded = decodeBridgeServerMessage(
        '{"type":"execution_event","executionId":"exec-1",'
        '"sessionId":"session-1","seq":4,"stateRevision":4,"phase":"verify",'
        '"lifecycle":"active","status":"running",'
        '"eventType":"verification_started","at":"2026-07-27T00:00:00.000Z",'
        '"payload":{"specId":"typecheck"}}',
      );

      expect(decoded, isA<BridgeExecutionEvent>());
      final parsed = decoded as BridgeExecutionEvent;
      expect(parsed.executionId, 'exec-1');
      expect(parsed.seq, 4);
      expect(parsed.stateRevision, 4);
      expect(parsed.phase, 'verify');
      expect(parsed.lifecycle, 'active');
      expect(parsed.status, 'running');
      expect(parsed.payload['specId'], 'typecheck');
    });

    test('parses an execution_snapshot with its steps', () {
      final decoded = decodeBridgeServerMessage(
        '{"type":"execution_snapshot","executionId":"exec-1",'
        '"sessionId":"session-1","seq":2,"stateRevision":2,'
        '"effectRevision":1,"phase":"act","lifecycle":"active",'
        '"status":"running","objective":"do it","evidence":[],'
        '"steps":[{"id":"step-1","description":"run it","status":"pending",'
        '"toolNames":["Write"]}]}',
      );

      expect(decoded, isA<BridgeExecutionSnapshot>());
      final parsed = decoded as BridgeExecutionSnapshot;
      expect(parsed.seq, 2);
      expect(parsed.effectRevision, 1);
      expect(parsed.steps, hasLength(1));
      expect(parsed.steps.first.toolNames, ['Write']);
    });
  });

  group('execution projection reducer', () {
    test('applies the next sequence', () {
      final state = reduceAll([event(1), event(2, phase: 'observe')]);

      expect(state.seq, 2);
      expect(state.phase, 'observe');
    });

    test('ignores a duplicate event', () {
      final state = reduceAll([event(1), event(1, phase: 'repair')]);

      expect(state.seq, 1);
      expect(state.phase, 'act');
    });

    test('ignores an older event', () {
      final state = reduceAll([event(1), event(2), event(1, phase: 'repair')]);

      expect(state.seq, 2);
      expect(state.phase, 'act');
    });

    test('buffers a short gap and drains it when the hole is filled', () {
      var state = reduceAll([event(1), event(3, phase: 'verify')]);

      expect(state.seq, 1, reason: 'event 3 waits for event 2');
      expect(state.needsSnapshot, isFalse);

      state = reduceExecutionProjection(state, event(2, phase: 'observe'));

      expect(state.seq, 3);
      expect(state.phase, 'verify');
      expect(state.buffered, isEmpty);
    });

    test('marks a gap it cannot close as needing a snapshot', () {
      final state = reduceAll([event(1), event(50)]);

      expect(state.seq, 1);
      expect(state.needsSnapshot, isTrue);
    });

    test('a snapshot replaces the projection and clears the gap', () {
      var state = reduceAll([event(1), event(50)]);
      expect(state.needsSnapshot, isTrue);

      state = reduceExecutionProjection(state, snapshot(60));

      expect(state.seq, 60);
      expect(state.needsSnapshot, isFalse);
      expect(state.phase, 'verify');
      expect(state.steps, hasLength(1));
    });

    test('a snapshot drops events at or below its sequence', () {
      var state = reduceAll([event(1), event(5)]);
      state = reduceExecutionProjection(state, snapshot(5));

      expect(state.buffered, isEmpty);
      expect(state.seq, 5);
    });

    test('ignores an event from another execution', () {
      final state = reduceAll([event(1), event(2, executionId: 'exec-other')]);

      expect(state.seq, 1);
    });

    test('maps terminal state without inspecting any text', () {
      final completed = reduceAll([
        event(1),
        event(2, lifecycle: 'terminal', status: 'completed', phase: 'finalize'),
      ]);
      final failed = reduceAll([
        event(1),
        event(2, lifecycle: 'terminal', status: 'failed', phase: 'finalize'),
      ]);

      expect(completed.isTerminal, isTrue);
      expect(completed.isCompleted, isTrue);
      expect(completed.isFailed, isFalse);
      expect(failed.isFailed, isTrue);
      expect(failed.isCompleted, isFalse);
    });
  });
}
