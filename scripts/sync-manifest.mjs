#!/usr/bin/env node
// 从 dist/ 里已下载的产物生成 manifest.json 的 artifacts 段。
// 用法：node scripts/sync-manifest.mjs --version 0.2.0 --rev 0ce0c6d --wire 1.1.0 --dist dist
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .join(' ')
    .split('--')
    .filter(Boolean)
    .map((chunk) => {
      const [k, ...rest] = chunk.trim().split(/\s+/);
      return [k, rest.join(' ')];
    })
);

const dist = path.resolve(ROOT, args.dist ?? 'dist');
const version = args.version;
if (!version) throw new Error('缺少 --version');

// 文件名约定：rvbench-windows-x64.exe / rvbench-darwin-arm64 / rvbench-linux-x64
const PATTERN = /^rvbench-(windows|darwin|linux)-(x64|arm64)(\.exe)?$/;

const artifacts = {};
for (const name of existsSync(dist) ? readdirSync(dist) : []) {
  const m = name.match(PATTERN);
  if (!m) continue;
  const key = `${m[1]}-${m[2]}`;
  const bytes = readFileSync(path.join(dist, name));
  artifacts[key] = {
    url: `https://github.com/rvbench/agent-plugin/releases/download/v${version}/${encodeURIComponent(name)}`,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    size: bytes.length,
  };
}

const missing = ['windows-x64', 'linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64'].filter(
  (k) => !artifacts[k]
);
if (missing.length) {
  console.warn(`! 缺少产物：${missing.join(', ')}；manifest 仍会写入已有平台`);
}

const manifest = {
  plugin_version: version,
  cli_version: version,
  cli_rev: args.rev ?? 'TBD',
  wire_version: args.wire ?? '1.1.0',
  artifacts,
};

writeFileSync(path.join(ROOT, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`manifest.json 写入 ${Object.keys(artifacts).length} 个平台`);
for (const [k, v] of Object.entries(artifacts)) console.log(`  ${k}  ${v.size} B  ${v.sha256.slice(0, 12)}…`);
