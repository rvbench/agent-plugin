import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 起一个 MCP server，喂若干条 NDJSON，收集响应后关闭 stdin。 */
function rpc(messages) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'mcp', 'server.mjs')], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (b) => (out += b));
    child.stderr.on('data', (b) => (err += b));
    child.on('error', reject);
    child.on('close', () => {
      const lines = out.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
      resolve({ lines, stderr: err });
    });
    for (const m of messages) child.stdin.write(`${JSON.stringify(m)}\n`);
    child.stdin.end();
  });
}

const init = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0' } },
};

test('initialize 回服务器信息与协议版本', async () => {
  const { lines } = await rpc([init]);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].result.serverInfo.name, 'rvbench');
  assert.ok(lines[0].result.protocolVersion);
});

test('tools/list 列出七个工具，每个都有 inputSchema', async () => {
  const { lines } = await rpc([{ jsonrpc: '2.0', id: 2, method: 'tools/list' }]);
  const tools = lines[0].result.tools;
  assert.equal(tools.length, 7);
  for (const t of tools) {
    assert.equal(typeof t.name, 'string');
    assert.equal(t.inputSchema.type, 'object');
  }
});

test('未知工具返回 isError 而不是崩溃', async () => {
  const { lines } = await rpc([
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'nope', arguments: {} } },
  ]);
  assert.equal(lines[0].result.isError, true);
});

test('通知（无 id）不产生响应', async () => {
  const { lines } = await rpc([{ jsonrpc: '2.0', method: 'notifications/initialized' }]);
  assert.equal(lines.length, 0);
});

test('tools.json 的每个 argv 首项都是已知子命令', async () => {
  const { readFileSync } = await import('node:fs');
  const registry = JSON.parse(readFileSync(path.join(ROOT, 'mcp', 'tools.json'), 'utf8'));
  const known = new Set(['init', 'control', 'auth', 'worker', 'validate', 'digest']);
  for (const tool of registry.tools) {
    assert.ok(known.has(tool.argv[0]), `${tool.name} 的 argv 首项 ${tool.argv[0]} 不是子命令`);
  }
});
