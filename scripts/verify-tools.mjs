#!/usr/bin/env node
// 检查 tools.json 的每条 argv 在 CLI 里真实存在：子命令能跑，flag 出现在 --help 里。
// 这是 MCP 与 CLI 不脱节的唯一保险——CLI 改了 flag，这里就红。
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LAUNCHER = path.join(ROOT, 'bin', 'rvbench.js');
const registry = JSON.parse(readFileSync(path.join(ROOT, 'mcp', 'tools.json'), 'utf8'));

const helpCache = new Map();
function helpFor(pathParts) {
  const key = pathParts.join(' ');
  if (!helpCache.has(key)) {
    const r = spawnSync(process.execPath, [LAUNCHER, ...pathParts, '--help'], { encoding: 'utf8' });
    helpCache.set(key, `${r.stdout ?? ''}${r.stderr ?? ''}`);
  }
  return helpCache.get(key);
}

function flatten(nodes, out = []) {
  for (const n of nodes) {
    if (typeof n === 'string') out.push(n);
    else if (Array.isArray(n)) flatten(n, out);
    else if (n && typeof n === 'object' && n.argv) flatten(n.argv, out);
  }
  return out;
}

let failed = 0;
for (const tool of registry.tools) {
  const tokens = flatten(tool.argv).filter((t) => !t.startsWith('{{'));
  const pathParts = tokens[0] === 'control' ? ['control', tokens[1]] : [tokens[0]];
  const help = helpFor(pathParts);

  if (/unknown subcommand|unrecognized subcommand/i.test(help)) {
    console.error(`✗ ${tool.name}: 子命令 ${pathParts.join(' ')} 不存在`);
    failed += 1;
    continue;
  }

  const flags = tokens.filter((t) => t.startsWith('--'));
  const missing = flags.filter((f) => !help.includes(f));
  if (missing.length) {
    console.error(`✗ ${tool.name}: ${pathParts.join(' ')} 缺 flag ${missing.join(', ')}`);
    failed += 1;
    continue;
  }
  console.log(`✓ ${tool.name}: ${pathParts.join(' ')} ${flags.join(' ')}`);
}

const STRICT = process.argv.includes('--strict');

if (failed) {
  const tail = `\n${failed} 个工具与 CLI 不一致。先加子命令/flag，再改 tools.json。`;
  if (STRICT) {
    console.error(tail);
    process.exit(1);
  }
  console.warn(`${tail}\n（当前为报告模式；CI 用 --strict 才拦截）`);
  process.exit(0);
}
console.log(`\n${registry.tools.length} 个工具全部对齐`);
