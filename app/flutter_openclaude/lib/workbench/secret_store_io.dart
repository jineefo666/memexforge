import 'dart:convert';
import 'dart:io';

import 'secret_store.dart';

const _keychainService = 'com.openclaude.memexforge.api-keys';

SecretStore createDefaultPlatformSecretStore() {
  if (Platform.isMacOS) {
    return const MacOsKeychainSecretStore();
  }
  return FilePermissionSecretStore();
}

/// Uses macOS system `/usr/bin/security` CLI to store API keys in the user's
/// login Keychain with zero extra pub dependencies.
final class MacOsKeychainSecretStore implements SecretStore {
  const MacOsKeychainSecretStore();

  @override
  Future<String?> read(String key) async {
    final result = await Process.run(
      '/usr/bin/security',
      ['find-generic-password', '-s', _keychainService, '-a', key, '-w'],
    );
    if (result.exitCode != 0) return null;
    final value = result.stdout.toString().trim();
    return value.isEmpty ? null : value;
  }

  @override
  Future<void> write(String key, String value) async {
    await Process.run(
      '/usr/bin/security',
      [
        'add-generic-password',
        '-U',
        '-s',
        _keychainService,
        '-a',
        key,
        '-w',
        value,
      ],
    );
  }

  @override
  Future<void> delete(String key) async {
    await Process.run(
      '/usr/bin/security',
      ['delete-generic-password', '-s', _keychainService, '-a', key],
    );
  }
}

/// Fallback for non-macOS desktops: separate JSON file restricted to chmod 0600.
final class FilePermissionSecretStore implements SecretStore {
  FilePermissionSecretStore([File? file]) : _file = file ?? _defaultFile();

  final File _file;

  static File _defaultFile() {
    final home =
        Platform.environment['HOME'] ?? Platform.environment['USERPROFILE'] ?? '.';
    return File('$home/.openclaude/secrets.json');
  }

  @override
  Future<String?> read(String key) async {
    final map = await _readAll();
    return map[key];
  }

  @override
  Future<void> write(String key, String value) async {
    final map = await _readAll();
    map[key] = value;
    await _writeAll(map);
  }

  @override
  Future<void> delete(String key) async {
    final map = await _readAll();
    map.remove(key);
    await _writeAll(map);
  }

  Future<Map<String, String>> _readAll() async {
    try {
      if (!await _file.exists()) return {};
      final decoded = jsonDecode(await _file.readAsString());
      if (decoded is! Map) return {};
      return {
        for (final entry in decoded.entries)
          if (entry.value is String) entry.key.toString(): entry.value as String,
      };
    } catch (_) {
      return {};
    }
  }

  Future<void> _writeAll(Map<String, String> map) async {
    await _file.parent.create(recursive: true);
    await _file.writeAsString(jsonEncode(map));
    if (!Platform.isWindows) {
      await Process.run('chmod', ['600', _file.path]);
    }
  }
}
