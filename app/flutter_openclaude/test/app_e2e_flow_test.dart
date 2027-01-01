import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_openclaude/bridge/bridge_client.dart';
import 'package:flutter_openclaude/bridge/bridge_transport.dart';
import 'package:flutter_openclaude/workbench/openclaude_app.dart';
import 'package:flutter_openclaude/workbench/secret_store.dart';
import 'package:flutter_openclaude/workbench/workbench_persistence.dart';
import 'package:flutter_test/flutter_test.dart';

class ControllableBridgeTransport implements BridgeTransport {
  final incoming = StreamController<String>.broadcast();
  final sent = <Map<String, dynamic>>[];

  @override
  Stream<String> get messages => incoming.stream;

  @override
  void send(String message) {
    final decoded = jsonDecode(message);
    if (decoded is Map<String, dynamic>) {
      sent.add(decoded);
    }
  }

  @override
  Future<void> close() async => incoming.close();
}

final class MemoryPersistenceStore implements WorkbenchPersistenceStore {
  Map<String, dynamic>? snapshot;

  @override
  Future<Map<String, dynamic>?> load() async => snapshot;

  @override
  Future<void> save(Map<String, dynamic> value) async {
    snapshot = Map<String, dynamic>.from(value);
  }
}

void main() {
  testWidgets(
    'full desktop E2E flow: provider setup, SecretStore, custom model, and streaming chat',
    (tester) async {
      await tester.binding.setSurfaceSize(const Size(1440, 900));
      addTearDown(() => tester.binding.setSurfaceSize(null));

      final transport = ControllableBridgeTransport();
      final persistence = MemoryPersistenceStore();
      final secretStore = MemorySecretStore();

      await tester.pumpWidget(
        OpenClaudeApp(
          createBridgeClient: (_) => BridgeClient(transport),
          persistenceStore: persistence,
          secretStore: secretStore,
        ),
      );
      await tester.pumpAndSettle();

      transport.incoming.add('{"type":"hello","protocolVersion":1}');
      await tester.pumpAndSettle();

      // 1. Navigate to Providers settings via ActivityRail.
      await tester.tap(find.byTooltip('Providers'));
      await tester.pumpAndSettle();

      expect(find.text('Provider settings'), findsOneWidget);
      expect(
        find.descendant(
          of: find.byKey(const ValueKey('model-dropdown')),
          matching: find.text('gpt-6.3-astra'),
        ),
        findsOneWidget,
      );

      // 2. Select DeepSeek -> deepseek-flash, test connection, verify Keychain/SecretStore persistence.
      await tester.tap(find.byKey(const ValueKey('provider-dropdown')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('DeepSeek').last);
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const ValueKey('model-dropdown')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('deepseek-flash').last);
      await tester.pumpAndSettle();

      await tester.enterText(
        find.byKey(const ValueKey('api-key-field')),
        'sk-e2e-deepseek-secret',
      );
      await tester.tap(find.byTooltip('Test connection'));
      await tester.pumpAndSettle();

      final probeReq = transport.sent.lastWhere(
        (m) => m['type'] == 'provider_connection_test',
      );
      transport.incoming.add(
        jsonEncode({
          'type': 'provider_connection_test_result',
          'requestId': probeReq['requestId'],
          'status': 'connected',
          'message': 'Connected',
          'durationMs': 18,
          'checkedAt': '2027-01-02T00:00:00.000Z',
        }),
      );
      await tester.pumpAndSettle();

      expect(find.text('配置成功'), findsOneWidget);
      expect(
        await secretStore.read(
          'DeepSeek::deepseek-flash::https://api.deepseek.com/v1',
        ),
        'sk-e2e-deepseek-secret',
      );
      expect(persistence.snapshot?.containsKey('apiKeysByRoute'), isFalse);
      expect(
        persistence.snapshot.toString(),
        isNot(contains('sk-e2e-deepseek-secret')),
      );

      // 3. Select Custom model... (自定义模型) and apply a custom model ID.
      await tester.tap(find.byKey(const ValueKey('model-dropdown')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Custom model... (自定义模型)').last);
      await tester.pumpAndSettle();

      await tester.enterText(
        find.byKey(const ValueKey('custom-model-field')),
        'deepseek-custom-e2e',
      );
      await tester.tap(find.byTooltip('Use custom endpoint'));
      await tester.pumpAndSettle();

      expect(
        persistence.snapshot?['provider']?['modelName'],
        'deepseek-custom-e2e',
      );

      // 4. Switch back to Chat, send prompt, verify streaming thinking + text + completion.
      await tester.tap(find.byTooltip('Chat'));
      await tester.pumpAndSettle();

      await tester.enterText(
        find.byKey(const ValueKey('composer-input')),
        'Check E2E streaming',
      );
      await tester.tap(find.byTooltip('Send'));
      await tester.pump();

      final startReq = transport.sent.lastWhere((m) => m['type'] == 'start');
      final requestId = startReq['requestId'] as String;

      transport.incoming.add(
        jsonEncode({
          'type': 'sdk_message',
          'requestId': requestId,
          'sessionId': 'e2e-session-1',
          'message': {
            'type': 'stream_event',
            'event': {
              'type': 'content_block_delta',
              'delta': {
                'type': 'thinking_delta',
                'thinking': 'Analyzing request...',
              },
            },
          },
        }),
      );
      transport.incoming.add(
        jsonEncode({
          'type': 'sdk_message',
          'requestId': requestId,
          'sessionId': 'e2e-session-1',
          'message': {
            'type': 'stream_event',
            'event': {
              'type': 'content_block_delta',
              'delta': {
                'type': 'text_delta',
                'text': 'E2E response OK.',
              },
            },
          },
        }),
      );
      transport.incoming.add(
        jsonEncode({
          'type': 'sdk_message',
          'requestId': requestId,
          'sessionId': 'e2e-session-1',
          'message': {
            'type': 'result',
            'subtype': 'success',
            'result': 'E2E response OK.',
          },
        }),
      );
      await tester.pumpAndSettle();

      expect(find.textContaining('E2E response OK.'), findsOneWidget);
      expect(find.text('Thinking...'), findsNothing);

      // Flush debounce persistence timer inside controller dispose.
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpAndSettle();
    },
  );
}
