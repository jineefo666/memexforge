import 'package:flutter/material.dart';

final _assetReferencePattern = RegExp(
  r'\[(img|doc|aud)_([a-zA-Z0-9]+)(?:#p(\d+)|@(\d{2}:\d{2}(?:-\d{2}:\d{2})?))?\]',
);

class ParsedAssetReference {
  const ParsedAssetReference({
    required this.raw,
    required this.kindPrefix,
    required this.assetId,
    this.page,
    this.timestamp,
  });

  final String raw;
  final String kindPrefix;
  final String assetId;
  final int? page;
  final String? timestamp;

  IconData get icon {
    return switch (kindPrefix) {
      'img' => Icons.image_outlined,
      'doc' => Icons.description_outlined,
      'aud' => Icons.graphic_eq_outlined,
      _ => Icons.attach_file,
    };
  }

  String get displayLabel {
    if (page != null) return '$assetId · p$page';
    if (timestamp != null) return '$assetId · $timestamp';
    return assetId;
  }
}

List<ParsedAssetReference> extractAssetReferences(String text) {
  final refs = <ParsedAssetReference>[];
  final seen = <String>{};
  for (final match in _assetReferencePattern.allMatches(text)) {
    final raw = match.group(0)!;
    if (!seen.add(raw)) continue;
    final prefix = match.group(1)!;
    final numPart = match.group(2)!;
    final pageStr = match.group(3);
    final timestamp = match.group(4);
    refs.add(
      ParsedAssetReference(
        raw: raw,
        kindPrefix: prefix,
        assetId: '${prefix}_$numPart',
        page: pageStr != null ? int.tryParse(pageStr) : null,
        timestamp: timestamp,
      ),
    );
  }
  return refs;
}

class AssetReferenceChips extends StatelessWidget {
  const AssetReferenceChips({
    super.key,
    required this.text,
    this.onReferenceTap,
  });

  final String text;
  final ValueChanged<ParsedAssetReference>? onReferenceTap;

  @override
  Widget build(BuildContext context) {
    final refs = extractAssetReferences(text);
    if (refs.isEmpty) return const SizedBox.shrink();

    return Wrap(
      spacing: 6,
      runSpacing: 6,
      children: [
        for (final ref in refs)
          ActionChip(
            key: ValueKey('asset-ref-chip-${ref.raw}'),
            avatar: Icon(ref.icon, size: 14),
            label: Text(
              ref.displayLabel,
              style: Theme.of(context).textTheme.labelSmall,
            ),
            visualDensity: VisualDensity.compact,
            onPressed: onReferenceTap != null ? () => onReferenceTap!(ref) : null,
          ),
      ],
    );
  }
}
