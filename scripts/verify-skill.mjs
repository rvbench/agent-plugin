#!/usr/bin/env node
// 校验 plugin.json 与 SKILL.md 是否符合 Agent Skills / Claude Code plugin 格式。
// 解析器只认 frontmatter 里的 `key: value` 与一层缩进，够这两份文件用。
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const errors = [];
const check = (ok, message) => {
  if (!ok) errors.push(message);
};

function parseFrontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  if (!m) return null;
  const out = {};
  let parent = null;
  for (const raw of m[1].split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    const indented = /^\s+/.test(raw);
    const line = raw.trim();
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
    if (indented && parent) {
      out[parent] ??= {};
      out[parent][key] = value;
      continue;
    }
    if (!value) {
      parent = key;
      out[key] = out[key] ?? {};
    } else {
      parent = null;
      out[key] = value;
    }
  }
  return out;
}

// ---- plugin.json ----
const pluginPath = path.join(ROOT, '.claude-plugin', 'plugin.json');
check(existsSync(pluginPath), '.claude-plugin/plugin.json 缺失');
if (existsSync(pluginPath)) {
  const plugin = JSON.parse(readFileSync(pluginPath, 'utf8'));
  check(typeof plugin.name === 'string' && plugin.name.length > 0, 'plugin.json: name 必填');
  check(!/\s/.test(plugin.name ?? ''), 'plugin.json: name 不能含空格');
  check(typeof plugin.description === 'string', 'plugin.json: description 建议填写');
  if (plugin.author !== undefined) {
    check(typeof plugin.author === 'object' && plugin.author !== null, 'plugin.json: author 必须是对象');
    check(typeof plugin.author?.name === 'string', 'plugin.json: author.name 必填');
  }
  if (plugin.version !== undefined) check(typeof plugin.version === 'string', 'plugin.json: version 必须是字符串');

  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  check(plugin.version === pkg.version, `版本不一致：plugin.json ${plugin.version} vs package.json ${pkg.version}`);
}

// ---- SKILL.md ----
const skillDir = path.join(ROOT, 'skills', 'rvbench');
const skillPath = path.join(skillDir, 'SKILL.md');
check(existsSync(skillPath), 'skills/rvbench/SKILL.md 缺失');

if (existsSync(skillPath)) {
  const text = readFileSync(skillPath, 'utf8');
  const fm = parseFrontmatter(text);
  check(fm !== null, 'SKILL.md 缺少 YAML frontmatter');

  if (fm) {
    const name = fm.name ?? '';
    check(/^[a-z0-9-]{1,64}$/.test(name), `name 非法：${name}（1-64，仅小写字母数字连字符）`);
    check(!name.startsWith('-') && !name.endsWith('-'), 'name 不能以连字符开头或结尾');
    check(!name.includes('--'), 'name 不能含连续连字符');
    check(name === path.basename(skillDir), `name 必须等于父目录名：${name} vs ${path.basename(skillDir)}`);

    const desc = fm.description ?? '';
    check(desc.length >= 1 && desc.length <= 1024, `description 长度 ${desc.length} 超出 1-1024`);
    check(/use when|使用|运行|跑/i.test(desc), 'description 应说明何时使用');

    if (fm.compatibility) check(fm.compatibility.length <= 500, 'compatibility 超出 500 字符');

    // 正文里出现的 references/xxx.md 必须存在
    for (const ref of text.matchAll(/references\/([\w-]+\.md)/g)) {
      const file = path.join(skillDir, 'references', ref[1]);
      check(existsSync(file), `SKILL.md 引用了不存在的 references/${ref[1]}`);
    }
  }
}

if (errors.length) {
  for (const e of errors) console.error(`✗ ${e}`);
  process.exit(1);
}
console.log('✓ plugin.json 与 SKILL.md 格式合规');
