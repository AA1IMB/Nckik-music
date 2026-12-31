import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildReleaseNotes } from './extract-release-notes.mjs';

const options = { markdown: '## [1.0.0]\n示例', version: '1.0.0', windows: true };

test('签名步骤跳过时，空输出或缺值均视为未签名', () => {
  const script = fileURLToPath(new URL('./extract-release-notes.mjs', import.meta.url));
  const log = fileURLToPath(new URL('../../CHANGELOG.md', import.meta.url));
  for (const args of [[], [''], ['false'], ['true']]) {
    const notes = execFileSync(process.execPath,
      [script, '--changelog', log, '--version', '1.0.0', '--windows', 'true', '--windows-signed', ...args],
      { encoding: 'utf8' });
    assert.match(notes, args[0] === 'true' ? /已通过数字签名校验/ : /未签名/);
  }
});

test('仅在本次 Windows 验签通过后声明签名', () => {
  for (const windowsSigned of [undefined, false, 'false', 'true']) {
    const notes = buildReleaseNotes({ ...options, windowsSigned });
    assert.match(notes, /未签名/);
    assert.match(notes, /Code signing policy/);
  }
  const signed = buildReleaseNotes({ ...options, windowsSigned: true, android: true });
  assert.match(signed, /已通过数字签名校验/);
  assert.doesNotMatch(signed, /未签名/);
  assert.match(signed, /arm64-v8a\.apk/);
});

test('Windows 缺少日志章节时保留政策链接，安卓单独发布不引用 Windows 签名', () => {
  assert.match(buildReleaseNotes({ ...options, markdown: '' }), /^### 安装与校验[\s\S]*Code signing policy/);
  const android = buildReleaseNotes({ ...options, windows: false, android: true, windowsSigned: true });
  assert.doesNotMatch(android, /Windows|Code signing policy/);
});
