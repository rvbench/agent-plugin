#!/usr/bin/env node
// 安装器：按平台取官方二进制，校验 sha256，落到 vendor/，再把 skill 软链进宿主目录。
// 不做构建、不碰源码、不读 Cargo.toml——这个包里没有源码。
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLATFORM = { win32: 'windows', darwin: 'darwin', linux: 'linux' };
const ARCH = { x64: 'x64', arm64: 'arm64' };
const HOST_SKILL_DIRS = [
  ['.claude', 'skills'],
  ['.codex', 'skills'],
  ['.workbuddy', 'skills'],
  ['.agents', 'skills'],
  ['.cursor', 'skills'],
];

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const FORCE = flag('--force');
const QUIET = flag('--quiet') || flag('--from-postinstall');
const POSTINSTALL = flag('--from-postinstall');
const SKIP_SKILL = flag('--no-skill');

const log = (...args) => {
  if (!QUIET) console.log(...args);
};
const warn = (...args) => console.warn(...args);

function targetKey() {
  const os = PLATFORM[process.platform];
  const arch = ARCH[process.arch];
  return os && arch ? `${os}-${arch}` : null;
}

function readManifest() {
  return JSON.parse(readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
}

async function download(url) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText} <- ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

async function installBinary(key, manifest) {
  const dir = path.join(ROOT, 'vendor', key);
  const exe = process.platform === 'win32' ? 'rvbench.exe' : 'rvbench';
  const dest = path.join(dir, exe);

  // 离线/内网/开发期：直接复制本地构建产物，不查 manifest。
  const local = process.env.RVBENCH_LOCAL_BIN;
  if (local) {
    if (!existsSync(local)) throw new Error(`RVBENCH_LOCAL_BIN 不存在：${local}`);
    mkdirSync(dir, { recursive: true });
    copyFileSync(local, dest);
    if (process.platform !== 'win32') chmodSync(dest, 0o755);
    log(`✓ 从本地复制 ${path.relative(ROOT, dest)}`);
    return dest;
  }

  const artifact = manifest.artifacts?.[key];
  if (!artifact) {
    const known = Object.keys(manifest.artifacts ?? {});
    throw new Error(
      `manifest.json 里没有 ${key} 的产物。` +
        (known.length ? ` 现有：${known.join(', ')}` : ' 该版本尚未发布任何平台产物。') +
        `\n  先给 rvbench-cli 打 tag，让 sync.yml 生成产物。`
    );
  }

  if (existsSync(dest) && !FORCE) {
    log(`✓ 二进制已存在 ${path.relative(ROOT, dest)}（--force 重装）`);
    return dest;
  }

  log(`→ 下载 ${key} ${manifest.cli_version} …`);
  const bytes = await download(artifact.url);
  const got = createHash('sha256').update(bytes).digest('hex');
  if (got !== artifact.sha256) {
    throw new Error(`sha256 不匹配\n  期望 ${artifact.sha256}\n  实际 ${got}`);
  }

  mkdirSync(dir, { recursive: true });
  const tmp = `${dest}.tmp`;
  rmSync(tmp, { force: true });
  writeFileSync(tmp, bytes);
  if (process.platform !== 'win32') chmodSync(tmp, 0o755);
  renameSync(tmp, dest);
  log(`✓ ${path.relative(ROOT, dest)}  sha256 ${got.slice(0, 12)}…`);
  return dest;
}

function linkSkill() {
  const source = path.join(ROOT, 'skills', 'rvbench');
  if (!existsSync(source)) return [];

  const linked = [];
  for (const parts of HOST_SKILL_DIRS) {
    const parent = path.join(homedir(), ...parts);
    if (!existsSync(parent)) continue; // 不替宿主造目录
    const dest = path.join(parent, 'rvbench');

    if (existsSync(dest)) {
      let same = false;
      try {
        same = realpathSync(dest) === realpathSync(source);
      } catch {
        same = false;
      }
      if (same) {
        linked.push(parts.join('/'));
        continue;
      }
      if (!FORCE) {
        warn(`! ${dest} 已存在且不是本包，跳过（--force 覆盖）`);
        continue;
      }
      rmSync(dest, { recursive: true, force: true });
    }

    try {
      // Windows 必须用 junction：Git Bash 的 ln -s 会退化成空目录。
      symlinkSync(source, dest, process.platform === 'win32' ? 'junction' : 'dir');
      linked.push(parts.join('/'));
      log(`✓ skill -> ${dest}`);
    } catch (error) {
      warn(`! 无法创建 ${dest}: ${error.message}\n  手动复制：${source}`);
    }
  }
  return linked;
}

function nextSteps(linked) {
  if (QUIET) return;
  console.log(`
下一步
  1. export RVBENCH_BASE=https://rvbench.hk.c4y.dev   # 本地 manager 可省
  2. rvbench --base "$RVBENCH_BASE" control workers    # 匿名可读，先确认连通
  3. rvbench --base "$RVBENCH_BASE" auth login         # 提交才需要；或在 /ui 建 token
                                                       #   export RVBENCH_TOKEN=rvb_...

skill 已装载：${linked.length ? linked.join(', ') : '无（未探测到宿主目录，见上）'}
`);
}

async function main() {
  const key = targetKey();
  if (!key) throw new Error(`不支持的平台 ${process.platform}/${process.arch}`);

  const manifest = readManifest();
  log(`rvbench agent ${manifest.plugin_version} · cli ${manifest.cli_version} · wire ${manifest.wire_version}`);

  await installBinary(key, manifest);
  const linked = SKIP_SKILL ? [] : linkSkill();
  nextSteps(linked);
}

main().catch((error) => {
  warn(`install 失败：${error.message}`);
  if (POSTINSTALL) {
    warn('（postinstall 不阻断 npm install；网络就绪后重跑 npx @rvbench/agent install）');
    process.exit(0);
  }
  process.exit(1);
});
