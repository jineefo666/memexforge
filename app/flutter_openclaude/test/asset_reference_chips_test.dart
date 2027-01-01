import 'package:flutter/material.dart';
import 'package:flutter_openclaude/workbench/asset_reference_chips.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('extractAssetReferences parses image, document page, and audio anchors without duplicates', () {
    final refs = extractAssetReferences(
      '请结合 [img_01] 的报错截图、需求 [doc_02#p4] 与语音 [aud_03@00:15] 修改逻辑，再次确认 [img_01]。',
    );

    expect(refs, hasLength(3));
    expect(refs[0].assetId, 'img_01');
    expect(refs[0].displayLabel, 'img_01');
    expect(refs[1].assetId, 'doc_02');
    expect(refs[1].page, 4);
    expect(refs[1].displayLabel, 'doc_02 · p4');
    expect(refs[2].assetId, 'aud_03');
    expect(refs[2].timestamp, '00:15');
    expect(refs[2].displayLabel, 'aud_03 · 00:15');
  });

  testWidgets('AssetReferenceChips renders interactive chips and invokes callback', (tester) async {
    ParsedAssetReference? tapped;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: AssetReferenceChips(
            text: '参考 [doc_02#p4] 和 [aud_03@00:15]',
            onReferenceTap: (ref) => tapped = ref,
          ),
        ),
      ),
    );

    expect(find.text('doc_02 · p4'), findsOneWidget);
    expect(find.text('aud_03 · 00:15'), findsOneWidget);

    await tester.tap(find.text('doc_02 · p4'));
    await tester.pumpAndSettle();

    expect(tapped?.assetId, 'doc_02');
    expect(tapped?.page, 4);
  });
}
