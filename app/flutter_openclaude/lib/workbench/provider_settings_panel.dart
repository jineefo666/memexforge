import 'package:flutter/material.dart';

import 'workbench_models.dart';

class ProviderSettingsPanel extends StatefulWidget {
  const ProviderSettingsPanel({
    super.key,
    required this.settings,
    this.visionSettings = const VisionProviderSettings(
      enabled: false,
      providerName: 'Vision OpenAI Compatible',
      modelName: 'qwen-vl-max',
      baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
      apiKeyConfigured: false,
    ),
    this.onChanged,
    this.onVisionChanged,
    this.onApiKeySubmitted,
    this.onTestConnection,
    this.onTestVisionConnection,
    this.errorMessage,
  });

  final ProviderSettings settings;
  final VisionProviderSettings visionSettings;
  final ValueChanged<ProviderSettings>? onChanged;
  final ValueChanged<VisionProviderSettings>? onVisionChanged;
  final ValueChanged<String>? onApiKeySubmitted;
  final ValueChanged<ProviderConnectionRequest>? onTestConnection;
  final ValueChanged<ProviderConnectionRequest>? onTestVisionConnection;
  final String? errorMessage;

  @override
  State<ProviderSettingsPanel> createState() => _ProviderSettingsPanelState();
}

class _ProviderSettingsPanelState extends State<ProviderSettingsPanel> {
  late final TextEditingController _apiKeyController;
  late final TextEditingController _customModelController;
  late final TextEditingController _customBaseUrlController;
  late final TextEditingController _visionModelController;
  late final TextEditingController _visionBaseUrlController;
  late final TextEditingController _visionApiKeyController;
  late String _providerName;
  late String _modelName;
  late bool _useCustomModel;
  late bool _apiKeyConfigured;
  late bool _visionEnabled;
  late bool _visionApiKeyConfigured;
  String? _configuredApiKey;
  String? _configuredVisionApiKey;
  String? _visionStatusMessage;

  @override
  void initState() {
    super.initState();
    final knownOption = _presetModelOptionFor(
      widget.settings.providerName,
      widget.settings.modelName,
    );
    final knownProviders = {
      for (final option in _allModelOptions) option.providerName,
    };
    _providerName = knownOption?.providerName ??
        (knownProviders.contains(widget.settings.providerName)
            ? widget.settings.providerName
            : _customProviderName);
    _modelName = knownOption?.model ?? widget.settings.modelName;
    _useCustomModel = knownOption == null;
    _apiKeyConfigured = widget.settings.apiKeyConfigured;
    _visionEnabled = widget.visionSettings.enabled;
    _visionApiKeyConfigured = widget.visionSettings.apiKeyConfigured;
    _apiKeyController = TextEditingController();
    _customModelController = TextEditingController(
      text: knownOption == null ? widget.settings.modelName : '',
    );
    _customBaseUrlController = TextEditingController(
      text: knownOption == null ? widget.settings.baseUrl : '',
    );
    _visionModelController = TextEditingController(
      text: widget.visionSettings.modelName,
    );
    _visionBaseUrlController = TextEditingController(
      text: widget.visionSettings.baseUrl,
    );
    _visionApiKeyController = TextEditingController();
  }

  @override
  void dispose() {
    _apiKeyController.dispose();
    _customModelController.dispose();
    _customBaseUrlController.dispose();
    _visionModelController.dispose();
    _visionBaseUrlController.dispose();
    _visionApiKeyController.dispose();
    super.dispose();
  }

  @override
  void didUpdateWidget(covariant ProviderSettingsPanel oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.settings.apiKeyConfigured !=
        widget.settings.apiKeyConfigured) {
      _apiKeyConfigured = widget.settings.apiKeyConfigured;
    }
    if (oldWidget.visionSettings.apiKeyConfigured !=
        widget.visionSettings.apiKeyConfigured) {
      _visionApiKeyConfigured = widget.visionSettings.apiKeyConfigured;
      _visionStatusMessage = widget.visionSettings.apiKeyConfigured
          ? 'Vision 配置成功'
          : null;
    }
    if (oldWidget.visionSettings.enabled != widget.visionSettings.enabled) {
      _visionEnabled = widget.visionSettings.enabled;
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return ListView(
      padding: const EdgeInsets.all(24),
      children: [
        Text('Provider settings', style: theme.textTheme.titleLarge),
        const SizedBox(height: 20),
        DropdownButtonFormField<String>(
          key: const ValueKey('provider-dropdown'),
          initialValue: _selectedProviderValue,
          decoration: const InputDecoration(labelText: 'Provider'),
          items: [
            for (final provider in _providerOptions)
              DropdownMenuItem(value: provider, child: Text(provider)),
          ],
          onChanged: (value) {
            if (value == null) return;
            if (value == _customProviderName) {
              setState(() {
                _providerName = value;
                _useCustomModel = true;
                _apiKeyConfigured = false;
              });
              final option = _customModelOptionFromFields();
              if (option != null) {
                _emit(
                  widget.settings.copyWith(
                    providerName: option.providerName,
                    modelName: option.model,
                    baseUrl: option.baseUrl,
                    apiKeyConfigured: false,
                  ),
                );
              }
              return;
            }
            final option = _modelOptionsForProvider(value).first;
            setState(() {
              _providerName = value;
              _modelName = option.model;
              _useCustomModel = false;
              _apiKeyConfigured = false;
              _customModelController.clear();
              _customBaseUrlController.clear();
            });
            _emit(
              widget.settings.copyWith(
                providerName: value,
                modelName: option.model,
                baseUrl: option.baseUrl,
                apiKeyConfigured: false,
              ),
            );
          },
        ),
        const SizedBox(height: 14),
        DropdownButtonFormField<String>(
          key: const ValueKey('model-dropdown'),
          initialValue: _selectedModelValue,
          decoration: const InputDecoration(labelText: 'Model'),
          items: [
            for (final option in _modelOptionsForProvider(_providerName))
              DropdownMenuItem(value: option.model, child: Text(option.model)),
            const DropdownMenuItem(
              value: _customModelOptionValue,
              child: Text(_customModelOptionLabel),
            ),
          ],
          onChanged: (value) {
            if (value == null) return;
            if (value == _customModelOptionValue) {
              setState(() {
                _useCustomModel = true;
                final defaultBaseUrl = _defaultBaseUrlForProvider(_providerName);
                if (_customBaseUrlController.text.trim().isEmpty &&
                    defaultBaseUrl != null) {
                  _customBaseUrlController.text = defaultBaseUrl;
                }
                if (_customModelController.text.trim().isEmpty &&
                    _providerName == _customProviderName) {
                  _customModelController.text = _modelName;
                }
              });
              return;
            }
            final option = _modelOptionFor(_providerName, value);
            setState(() {
              _providerName = option.providerName;
              _modelName = value;
              _useCustomModel = false;
              _apiKeyConfigured = false;
            });
            _emit(
              widget.settings.copyWith(
                providerName: option.providerName,
                modelName: value,
                baseUrl: option.baseUrl,
                apiKeyConfigured: false,
              ),
            );
          },
        ),
        const SizedBox(height: 14),
        TextField(
          key: const ValueKey('custom-model-field'),
          controller: _customModelController,
          decoration: const InputDecoration(
            labelText: 'Custom model',
            hintText: 'e.g. gpt-6.3-astra or your custom model ID',
            prefixIcon: Icon(Icons.tune_outlined),
          ),
          textInputAction: TextInputAction.next,
          onSubmitted: (_) => _applyCustomEndpoint(),
        ),
        const SizedBox(height: 14),
        TextField(
          key: const ValueKey('custom-base-url-field'),
          controller: _customBaseUrlController,
          decoration: InputDecoration(
            labelText: 'Custom base URL',
            hintText: 'Optional for preset providers; required for custom endpoints',
            prefixIcon: const Icon(Icons.link_outlined),
            suffixIcon: Tooltip(
              message: 'Use custom endpoint',
              child: IconButton(
                icon: const Icon(Icons.check_circle_outline),
                onPressed: _applyCustomEndpoint,
              ),
            ),
          ),
          keyboardType: TextInputType.url,
          textInputAction: TextInputAction.done,
          onSubmitted: (_) => _applyCustomEndpoint(),
        ),
        const SizedBox(height: 14),
        TextField(
          key: const ValueKey('api-key-field'),
          controller: _apiKeyController,
          obscureText: true,
          enableSuggestions: false,
          autocorrect: false,
          decoration: InputDecoration(
            labelText: 'API key',
            helperText: _apiKeyConfigured
                ? 'Configured. Enter a new key to replace it.'
                : 'Stored by the provider bridge when submitted.',
            suffixIcon: Tooltip(
              message: 'Test and save API key',
              child: IconButton(
                icon: Icon(
                  _apiKeyConfigured
                      ? Icons.verified_user_outlined
                      : Icons.key_outlined,
                ),
                onPressed: _testConnection,
              ),
            ),
          ),
          textInputAction: TextInputAction.done,
          onSubmitted: _submitApiKey,
        ),
        const SizedBox(height: 16),
        Row(
          children: [
            Icon(_apiKeyConfigured ? Icons.lock_open : Icons.lock_outline),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                _apiKeyConfigured ? '配置成功' : 'API key not configured',
              ),
            ),
            Tooltip(
              message: 'Test connection',
              child: IconButton(
                icon: const Icon(Icons.network_check),
                onPressed: _testConnection,
              ),
            ),
          ],
        ),
        const SizedBox(height: 28),
        Text('Vision model', style: theme.textTheme.titleMedium),
        const SizedBox(height: 10),
        SwitchListTile(
          key: const ValueKey('vision-enabled-switch'),
          contentPadding: EdgeInsets.zero,
          title: const Text('Use vision adapter for text-only models'),
          value: _visionEnabled,
          onChanged: (value) {
            setState(() => _visionEnabled = value);
            _emitVision(_visionSettingsFromFields(enabled: value));
          },
        ),
        const SizedBox(height: 10),
        TextField(
          key: const ValueKey('vision-model-field'),
          controller: _visionModelController,
          decoration: const InputDecoration(
            labelText: 'Vision model',
            prefixIcon: Icon(Icons.image_search_outlined),
          ),
          textInputAction: TextInputAction.next,
          onChanged: (_) => _emitVision(_visionSettingsFromFields()),
        ),
        const SizedBox(height: 14),
        TextField(
          key: const ValueKey('vision-base-url-field'),
          controller: _visionBaseUrlController,
          decoration: const InputDecoration(
            labelText: 'Vision base URL',
            prefixIcon: Icon(Icons.link_outlined),
          ),
          keyboardType: TextInputType.url,
          textInputAction: TextInputAction.next,
          onChanged: (_) => _emitVision(_visionSettingsFromFields()),
        ),
        const SizedBox(height: 14),
        TextField(
          key: const ValueKey('vision-api-key-field'),
          controller: _visionApiKeyController,
          obscureText: true,
          enableSuggestions: false,
          autocorrect: false,
          decoration: InputDecoration(
            labelText: 'Vision API key',
            helperText: _visionApiKeyConfigured
                ? 'Configured. Enter a new key to replace it.'
                : 'Used only when the primary model cannot read images.',
            suffixIcon: Tooltip(
              message: 'Test and save vision API key',
              child: IconButton(
                key: const ValueKey('vision-api-key-submit-button'),
                icon: Icon(
                  _visionApiKeyConfigured
                      ? Icons.verified_user_outlined
                      : Icons.key_outlined,
                ),
                onPressed: _testVisionConnection,
              ),
            ),
          ),
          textInputAction: TextInputAction.done,
          onSubmitted: (_) => _testVisionConnection(),
        ),
        const SizedBox(height: 16),
        Row(
          children: [
            Icon(
              _visionApiKeyConfigured ? Icons.lock_open : Icons.lock_outline,
            ),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                _visionStatusMessage ??
                    (_visionApiKeyConfigured
                        ? 'Vision 配置成功'
                        : 'Vision API key not configured'),
              ),
            ),
            TextButton.icon(
              icon: const Icon(Icons.network_check),
              label: const Text('Test & save'),
              onPressed: _testVisionConnection,
            ),
          ],
        ),
        if (widget.errorMessage?.isNotEmpty == true) ...[
          const SizedBox(height: 10),
          Text(
            widget.errorMessage!,
            style: theme.textTheme.bodySmall?.copyWith(
              color: theme.colorScheme.error,
            ),
          ),
        ],
      ],
    );
  }

  void _emit(ProviderSettings settings) {
    widget.onChanged?.call(settings);
  }

  void _emitVision(VisionProviderSettings settings) {
    widget.onVisionChanged?.call(settings);
  }

  void _submitApiKey(String value) {
    final apiKey = value.trim();
    if (apiKey.isEmpty) return;
    _testConnection();
  }

  void _applyCustomEndpoint() {
    final option = _customModelOptionFromFields();
    if (option == null) return;
    setState(() {
      _providerName = option.providerName;
      _modelName = option.model;
      _useCustomModel = true;
      _apiKeyConfigured = false;
    });
    _emit(
      widget.settings.copyWith(
        providerName: option.providerName,
        modelName: option.model,
        baseUrl: option.baseUrl,
        apiKeyConfigured: false,
      ),
    );
  }

  void _testConnection() {
    final enteredApiKey = _apiKeyController.text.trim();
    final apiKey = enteredApiKey.isNotEmpty ? enteredApiKey : _configuredApiKey;
    if (apiKey == null || apiKey.isEmpty) return;

    final customOption = _useCustomModel || _providerName == _customProviderName
        ? _customModelOptionFromFields()
        : null;
    final option = customOption ?? _modelOptionFor(_providerName, _modelName);
    if (customOption != null &&
        (_providerName != customOption.providerName ||
            _modelName != customOption.model)) {
      setState(() {
        _providerName = customOption.providerName;
        _modelName = customOption.model;
      });
    }
    final request = ProviderConnectionRequest(
      providerName: option.providerName,
      modelName: option.model,
      baseUrl: option.baseUrl,
      apiKey: apiKey,
    );
    _configuredApiKey = apiKey;
    widget.onTestConnection?.call(request);
    _apiKeyController.clear();
  }

  void _testVisionConnection() {
    final settings = _visionSettingsFromFields(enabled: true);
    if (settings.modelName.isEmpty || settings.baseUrl.isEmpty) {
      setState(() {
        _visionStatusMessage = 'Vision model and base URL are required.';
      });
      return;
    }
    final enteredApiKey = _visionApiKeyController.text.trim();
    final apiKey = enteredApiKey.isNotEmpty
        ? enteredApiKey
        : _configuredVisionApiKey;
    if (apiKey == null || apiKey.isEmpty) {
      setState(() {
        _visionStatusMessage = 'Enter a Vision API key first.';
      });
      return;
    }
    setState(() {
      _visionEnabled = true;
      _visionStatusMessage = 'Testing vision connection...';
    });
    _emitVision(settings);
    _configuredVisionApiKey = apiKey;
    widget.onTestVisionConnection?.call(
      ProviderConnectionRequest(
        providerName: settings.providerName,
        modelName: settings.modelName,
        baseUrl: settings.baseUrl,
        apiKey: apiKey,
      ),
    );
    _visionApiKeyController.clear();
  }

  VisionProviderSettings _visionSettingsFromFields({bool? enabled}) {
    return widget.visionSettings.copyWith(
      enabled: enabled ?? _visionEnabled,
      providerName: 'Vision OpenAI Compatible',
      modelName: _visionModelController.text.trim(),
      baseUrl: _normalizedBaseUrl(_visionBaseUrlController.text.trim()),
      apiKeyConfigured: false,
    );
  }

  String _normalizedBaseUrl(String value) {
    if (value.isEmpty || value.contains('://')) return value;
    return 'https://$value';
  }

  List<String> get _providerOptions {
    final providers = {
      for (final option in _allModelOptions) option.providerName,
      _customProviderName,
    }.toList();
    if (providers.contains(_providerName)) return providers;
    return [_providerName, ...providers];
  }

  String get _selectedProviderValue {
    return _providerOptions.contains(_providerName)
        ? _providerName
        : _providerOptions.first;
  }

  String get _selectedModelValue {
    if (_useCustomModel) return _customModelOptionValue;
    final options = _modelOptionsForProvider(_providerName);
    if (options.isEmpty) return _customModelOptionValue;
    return options.any((option) => option.model == _modelName)
        ? _modelName
        : options.first.model;
  }

  List<_ModelOption> _modelOptionsForProvider(String providerName) {
    final options = [
      for (final option in _allModelOptions)
        if (option.providerName == providerName) option,
    ];
    if (providerName == _customProviderName) {
      return const [];
    }
    if (options.any((option) => option.model == _modelName)) return options;
    if (providerName == widget.settings.providerName &&
        !_useCustomModel &&
        _modelName != _customModelOptionValue) {
      return [
        _ModelOption(
          model: _modelName,
          providerName: widget.settings.providerName,
          baseUrl: widget.settings.baseUrl,
        ),
        ...options,
      ];
    }
    return options.isEmpty
        ? [
            _ModelOption(
              model: _modelName,
              providerName: providerName,
              baseUrl: widget.settings.baseUrl,
            ),
          ]
        : options;
  }

  _ModelOption _modelOptionFor(String providerName, String modelName) {
    final presetOption = _presetModelOptionFor(providerName, modelName);
    if (presetOption != null) return presetOption;
    if (providerName == _customProviderName) {
      return _customModelOptionFromFields() ??
          _ModelOption(
            model: modelName,
            providerName: providerName,
            baseUrl: widget.settings.baseUrl,
          );
    }
    return _ModelOption(
      model: modelName,
      providerName: providerName,
      baseUrl: widget.settings.baseUrl,
    );
  }

  String? _defaultBaseUrlForProvider(String providerName) {
    for (final option in _allModelOptions) {
      if (option.providerName == providerName) return option.baseUrl;
    }
    return null;
  }

  _ModelOption? _customModelOptionFromFields() {
    final model = _customModelController.text.trim();
    final rawBaseUrl = _customBaseUrlController.text.trim();
    if (model.isEmpty) return null;
    final providerDefaultBaseUrl = _defaultBaseUrlForProvider(_providerName);
    final baseUrl = _normalizedBaseUrl(
      rawBaseUrl.isNotEmpty ? rawBaseUrl : (providerDefaultBaseUrl ?? ''),
    );
    if (baseUrl.isEmpty) return null;
    final resolvedProviderName =
        _providerName != _customProviderName &&
            providerDefaultBaseUrl != null &&
            (rawBaseUrl.isEmpty || baseUrl == providerDefaultBaseUrl)
        ? _providerName
        : _customProviderName;
    return _ModelOption(
      model: model,
      providerName: resolvedProviderName,
      baseUrl: baseUrl,
    );
  }

  _ModelOption? _presetModelOptionFor(String providerName, String modelName) {
    for (final option in _allModelOptions) {
      if (option.providerName == providerName && option.model == modelName) {
        return option;
      }
    }
    return null;
  }
}

final class _ModelOption {
  const _ModelOption({
    required this.model,
    required this.providerName,
    required this.baseUrl,
  });

  final String model;
  final String providerName;
  final String baseUrl;
}

const _customProviderName = 'Custom OpenAI Compatible';
const _customModelOptionValue = '__custom_model__';
const _customModelOptionLabel = 'Custom model... (自定义模型)';

const _allModelOptions = [
  _ModelOption(
    model: 'gpt-6.3-astra',
    providerName: 'OpenAI Compatible',
    baseUrl: 'https://api.openai.com/v1',
  ),
  _ModelOption(
    model: 'gpt-6.2-sol',
    providerName: 'OpenAI Compatible',
    baseUrl: 'https://api.openai.com/v1',
  ),
  _ModelOption(
    model: 'gpt-6.1-terra',
    providerName: 'OpenAI Compatible',
    baseUrl: 'https://api.openai.com/v1',
  ),
  _ModelOption(
    model: 'gpt-6-luna',
    providerName: 'OpenAI Compatible',
    baseUrl: 'https://api.openai.com/v1',
  ),
  _ModelOption(
    model: 'deepseek-v4-pro',
    providerName: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
  ),
  _ModelOption(
    model: 'deepseek-v4.1-flash-1214',
    providerName: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
  ),
  _ModelOption(
    model: 'deepseek-flash',
    providerName: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
  ),
  _ModelOption(
    model: 'qwen4-max',
    providerName: 'Qwen / DashScope',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
  ),
  _ModelOption(
    model: 'qwen3.7-max',
    providerName: 'Qwen / DashScope',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
  ),
  _ModelOption(
    model: 'qwen3.6-plus',
    providerName: 'Qwen / DashScope',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
  ),
  _ModelOption(
    model: 'qwen3.6-flash',
    providerName: 'Qwen / DashScope',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
  ),
  _ModelOption(
    model: 'qwen3-coder-plus',
    providerName: 'Qwen / DashScope',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
  ),
  _ModelOption(
    model: 'qwen3-coder-next',
    providerName: 'Qwen / DashScope',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
  ),
  _ModelOption(
    model: 'glm-5.4',
    providerName: 'Z.AI GLM',
    baseUrl: 'https://api.z.ai/api/coding/paas/v4',
  ),
  _ModelOption(
    model: 'glm-5.3',
    providerName: 'Z.AI GLM',
    baseUrl: 'https://api.z.ai/api/coding/paas/v4',
  ),
  _ModelOption(
    model: 'glm-5.2',
    providerName: 'Z.AI GLM',
    baseUrl: 'https://api.z.ai/api/coding/paas/v4',
  ),
  _ModelOption(
    model: 'glm-5.3-flash',
    providerName: 'Z.AI GLM',
    baseUrl: 'https://api.z.ai/api/coding/paas/v4',
  ),
  _ModelOption(
    model: 'gemini-4-carbon',
    providerName: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
  ),
  _ModelOption(
    model: 'gemini-4-neon',
    providerName: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
  ),
  _ModelOption(
    model: 'gemini-4-hydrogen',
    providerName: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
  ),
  _ModelOption(
    model: 'gemini-4-argon',
    providerName: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
  ),
  _ModelOption(
    model: 'gemini-3.8-flash',
    providerName: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
  ),
  _ModelOption(
    model: 'gemini-3.6-flash',
    providerName: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
  ),
  _ModelOption(
    model: 'claude-opus-5-6',
    providerName: 'Anthropic',
    baseUrl: 'https://api.anthropic.com',
  ),
  _ModelOption(
    model: 'claude-sonnet-5-6',
    providerName: 'Anthropic',
    baseUrl: 'https://api.anthropic.com',
  ),
  _ModelOption(
    model: 'claude-fable-5-2',
    providerName: 'Anthropic',
    baseUrl: 'https://api.anthropic.com',
  ),
  _ModelOption(
    model: 'claude-haiku-5-5',
    providerName: 'Anthropic',
    baseUrl: 'https://api.anthropic.com',
  ),
  _ModelOption(
    model: 'qwen3-coder:latest',
    providerName: 'Ollama',
    baseUrl: 'http://localhost:11434/v1',
  ),
  _ModelOption(
    model: 'gemma4:26b',
    providerName: 'Ollama',
    baseUrl: 'http://localhost:11434/v1',
  ),
  _ModelOption(
    model: 'llama3.3:latest',
    providerName: 'Ollama',
    baseUrl: 'http://localhost:11434/v1',
  ),
];
