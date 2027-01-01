import 'dart:convert';
import 'dart:typed_data';

import 'package:file_selector/file_selector.dart';
import 'package:flutter_openclaude/workbench/chat_attachment_picker.dart';
import 'package:flutter_openclaude/workbench/workbench_models.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('classifies image text and generic attachments', () {
    expect(
      chatAttachmentKindForFile(name: 'mockup.png', mimeType: 'image/png'),
      ChatAttachmentKind.image,
    );
    expect(
      chatAttachmentKindForFile(
        name: 'requirements.md',
        mimeType: 'application/octet-stream',
      ),
      ChatAttachmentKind.text,
    );
    expect(
      chatAttachmentKindForFile(
        name: 'archive.zip',
        mimeType: 'application/zip',
      ),
      ChatAttachmentKind.file,
    );
  });

  test('classifies multimodal file extensions and guards empty images', () async {
    final cases = <(String, String, ChatAttachmentKind)>[
      ('shot.png', 'image/png', ChatAttachmentKind.image),
      ('banner.webp', 'image/webp', ChatAttachmentKind.image),
      ('notes.md', 'text/markdown', ChatAttachmentKind.text),
      ('main.ts', 'application/octet-stream', ChatAttachmentKind.text),
      ('spec.pdf', 'application/pdf', ChatAttachmentKind.file),
      (
        'report.docx',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        ChatAttachmentKind.file,
      ),
      ('voice.mp3', 'audio/mpeg', ChatAttachmentKind.file),
      ('clip.wav', 'audio/wav', ChatAttachmentKind.file),
      ('bundle.zip', 'application/zip', ChatAttachmentKind.file),
    ];

    for (final (name, mime, expected) in cases) {
      expect(
        chatAttachmentKindForFile(name: name, mimeType: mime),
        expected,
        reason: 'Unexpected kind for $name ($mime)',
      );
    }

    final pngBytes = Uint8List.fromList([137, 80, 78, 71]);
    final attachments = await chatAttachmentsFromFiles([
      XFile.fromData(Uint8List(0), name: 'empty.png', mimeType: 'image/png'),
      XFile.fromData(pngBytes, name: 'valid.png', mimeType: 'image/png'),
    ]);

    expect(attachments, hasLength(2));
    expect(attachments[0].kind, ChatAttachmentKind.image);
    expect(attachments[0].dataBase64, isNull);
    expect(attachments[1].kind, ChatAttachmentKind.image);
    expect(attachments[1].dataBase64, base64Encode(pngBytes));
  });

  test('truncates long text previews', () {
    final content = attachmentTextPreview('a' * 13000);

    expect(content.length, lessThan(13000));
    expect(content, endsWith('[Attachment preview truncated]'));
  });
}
