#!/usr/bin/env node
// rvbench 启动器：找到本包 vendor/ 下对应平台的官方二进制，原样透传 argv。
// 这一层不做任何参数处理——参数校验、退出码、输出格式全部由 Rust 侧负责。
'use strict';

const { spawnSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const path = require('node:path');

const PLATFORM = { win32: 'windows', darwin: 'darwin', linux: 'linux' };
const ARCH = { x64: 'x64', arm64: 'arm64' };

function targetKey() {
  const os = PLATFORM[process.platform];
  const arch = ARCH[process.arch];
  if (!os || !arch) return null;
  return `${os}-${arch}`;
}

function main() {
  const argv = process.argv.slice(2);

  // `rvbench mcp` 是 MCP server 的入口，不走二进制。
  if (argv[0] === 'mcp') {
    const result = spawnSync(process.execPath, [path.join(__dirname, '..', 'mcp', 'server.mjs'), ...argv.slice(1)], {
      stdio: 'inherit',
    });
    return result.status ?? 1;
  }

  const key = targetKey();
  if (!key) {
    console.error(
      `rvbench: 不支持的平台 ${process.platform}/${process.arch}。` +
        `支持的组合见 manifest.json 的 artifacts。`
    );
    return 127;
  }

  const exe = process.platform === 'win32' ? 'rvbench.exe' : 'rvbench';
  const bin = path.join(__dirname, '..', 'vendor', key, exe);

  if (!existsSync(bin)) {
    console.error(
      `rvbench: 缺少 ${key} 二进制。\n` +
        `  修复：npx @rvbench/agent install --force\n` +
        `  离线：从 https://github.com/rvbench/agent-plugin/releases 下载 ${key} 包，` +
        `解压到 ${path.dirname(bin)}`
    );
    return 127;
  }

  const result = spawnSync(bin, process.argv.slice(2), { stdio: 'inherit' });
  if (result.error) {
    console.error(`rvbench: 启动失败 ${result.error.message}`);
    return 127;
  }
  return result.status ?? 1;
}

process.exit(main());
