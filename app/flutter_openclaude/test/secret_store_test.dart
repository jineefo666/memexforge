import 'dart:io';

import 'package:flutter_openclaude/workbench/secret_store.dart';
import 'package:flutter_openclaude/workbench/secret_store_io.dart';
import 'package:flutter_openclaude/workbench/workbench_models.dart';
import 'package:flutter_openclaude/workbench/workbench_persistence_store.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('MemorySecretStore reads, writes, and deletes values', () async {
    final store = MemorySecretStore();
    expect(await store.read('route-a'), isNull);
    await store.write('route-a', 'sk-test-123');
    expect(await store.read('route-a'), 'sk-test-123');
    await store.delete('route-a');
    expect(await store.read('route-a'), isNull);
  });

  test('FilePermissionSecretStore persists secrets with restricted file access', () async {
    final dir = await Directory.systemTemp.createTemp('secret-store-test-');
    try {
      final file = File('${dir.path}/secrets.json');
      final store = FilePermissionSecretStore(file);
      await store.write('openai:gpt-4o', 'sk-file-secret');
      expect(await store.read('openai:gpt-4o'), 'sk-file-secret');
      await store.delete('openai:gpt-4o');
      expect(await store.read('openai:gpt-4o'), isNull);
    } finally {
      await dir.delete(recursive: true);
    }
  });

  test('encodePersistedWorkbenchState omits plaintext apiKeysByRoute by default', () {
    final state = createInitialWorkbenchState();
    final encoded = encodePersistedWorkbenchState(
      state: state,
      apiKeysByRoute: {'openai:gpt-4o': 'sk-never-plaintext'},
    );
    expect(encoded.containsKey('apiKeysByRoute'), isFalse);

    final withKeys = encodePersistedWorkbenchState(
      state: state,
      apiKeysByRoute: {'openai:gpt-4o': 'sk-explicit-compat'},
      includeApiKeys: true,
    );
    expect(withKeys['apiKeysByRoute'], {'openai:gpt-4o': 'sk-explicit-compat'});
  });
}
