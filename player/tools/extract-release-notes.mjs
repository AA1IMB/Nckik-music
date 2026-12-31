import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

function escapeRegExp(text) {
  return String(text || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function extractChangelogSection(markdown, { tag = '', version = '' } = {}) {
  const candidates = [...new Set([
    tag,
    version,
    version ? `v${version}` : '',
    tag.startsWith('v') ? tag.slice(1) : ''
  ].filter(Boolean))];
  if (!candidates.length) return '';

  const normalized = String(markdown || '').replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');

  for (const key of candidates) {
    const headingRe = new RegExp(`^##\\s+\\[?${escapeRegExp(key)}\\]?(?:\\s|$)`);
    const start = lines.findIndex(line => headingRe.test(line.trim()));
    if (start < 0) continue;

    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) {
      if (/^##\s+/.test(lines[i])) {
        end = i;
        break;
      }
    }
    const body = lines.slice(start + 1, end).join('\n').trim();
    if (body) return body;
  }
  return '';
}

export function buildReleaseNotes({ markdown, tag = '', version = '', windows = false, windowsSigned = false, android = false } = {}) {
  const section = extractChangelogSection(markdown, { tag, version });
  if (!section && !windows) return '';

  const installLines = [];
  if (windows) {
    installLines.push(
      `- **Windows 安装版（推荐）** 下载 \`NckiksMusic-Setup-${version}.exe\`。`,
      `- **Windows 免安装版** 下载 \`NckiksMusic-Portable-${version}.exe\`，放到独立目录后直接运行。`,
      `- ${windowsSigned === true
        ? 'Windows 安装版、便携版和内置音频引擎已通过数字签名校验。'
        : 'Windows 包未签名，请先核对下载来源和 SHA-256 校验值。'} [Code signing policy](https://github.com/AA1IMB/Nckik-music/blob/main/docs/code-signing.md)`
    );
  }
  if (android) {
    installLines.push(
      `- **Android 客户端**：下载 \`NckiksMusic-Android-${version}-arm64-v8a.apk\` 直接安装（正式签名构建，可与应用内更新覆盖安装）。`
    );
  }
  if (installLines.length) {
    installLines.push('- **完整性校验**：可使用同发布的 `SHA256SUMS.txt` 校验安装包哈希。');
  }

  return installLines.length
    ? `${section}\n\n### 安装与校验\n\n${installLines.join('\n')}\n`.trimStart()
    : `${section}\n`;
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      out[key] = next;
      i++;
    } else {
      out[key] = key === 'windows-signed' ? 'false' : 'true';
    }
  }
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseArgs(process.argv.slice(2));
  const changelogPath = args.changelog || 'CHANGELOG.md';
  const markdown = readFileSync(changelogPath, 'utf8');
  const notes = buildReleaseNotes({
    markdown,
    tag: args.tag || '',
    version: args.version || '',
    windows: args.windows === 'true',
    windowsSigned: args['windows-signed'] === 'true',
    android: args.android === 'true'
  });
  if (args.out) {
    writeFileSync(args.out, notes, 'utf8');
  } else if (notes) {
    process.stdout.write(notes);
  }
}
