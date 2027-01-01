import 'secret_store_stub.dart'
    if (dart.library.io) 'secret_store_io.dart';

abstract interface class SecretStore {
  Future<String?> read(String key);
  Future<void> write(String key, String value);
  Future<void> delete(String key);
}

SecretStore createPlatformSecretStore() => createDefaultPlatformSecretStore();

final class MemorySecretStore implements SecretStore {
  MemorySecretStore([Map<String, String>? initial])
    : _values = Map<String, String>.from(initial ?? const {});

  final Map<String, String> _values;

  @override
  Future<String?> read(String key) async => _values[key];

  @override
  Future<void> write(String key, String value) async {
    _values[key] = value;
  }

  @override
  Future<void> delete(String key) async {
    _values.remove(key);
  }
}
