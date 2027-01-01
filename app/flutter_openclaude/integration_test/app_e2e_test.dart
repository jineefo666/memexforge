import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_openclaude/bridge/bridge_client.dart';
import 'package:flutter_openclaude/bridge/bridge_transport.dart';
import 'package:flutter_openclaude/workbench/openclaude_app.dart';
import 'package:flutter_openclaude/workbench/secret_store.dart';
import 'package:flutter_openclaude/workbench/workbench_persistence.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';

class _NoopBridgeTransport implements BridgeTransport {
  final _incoming = StreamController<String>.broadcast();

  @override
  Stream<String> get messages => _incoming.stream;

  @override
  void send(String message) {}

  @override
  Future<void> close() async => _incoming.close();
}

final class _MemoryPersistence implements WorkbenchPersistenceStore {
  @override
  Future<Map<String, dynamic>?> load() async => null;

  @override
  Future<void> save(Map<String, dynamic> snapshot) async {}
}

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('macOS desktop smoke launches MemexForge workbench', (
    tester,
  ) async {
    await tester.pumpWidget(
      OpenClaudeApp(
        createBridgeClient: (_) => BridgeClient(_NoopBridgeTransport()),
        persistenceStore: _MemoryPersistence(),
        secretStore: MemorySecretStore(),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('MemexForge'), findsWidgets);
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

    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pumpAndSettle();
  });
}
