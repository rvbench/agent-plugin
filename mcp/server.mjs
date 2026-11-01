#!/usr/bin/env node
// MCP server：把 tool call 翻译成 `rvbench` 的 argv，再把 stdout JSON 包成 tool result。
// 这里没有 HTTP 客户端，也没有合同校验——两者都在 Rust 侧，只有一份实现。
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REGISTRY = JSON.parse(readFileSync(path.join(ROOT, 'mcp', 'tools.json'), 'utf8'));
const LAUNCHER = path.join(ROOT, 'bin', 'rvbench.js');
const VERSION = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const PROTOCOL = '2024-11-05';

const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
const log = (...args) => process.stderr.write(`[rvbench-mcp] ${args.join(' ')}\n`);

// `rvbench mcp --base X` 与 `rvbench-mcp --base X` 两种入口都接受。
const argvIn = process.argv.slice(2);
const rest = argvIn[0] === 'mcp' ? argvIn.slice(1) : argvIn;
const baseIndex = rest.indexOf('--base');
const BASE = baseIndex >= 0 ? rest[baseIndex + 1] : null;
if (baseIndex >= 0 && !BASE) {
  log('--base 缺少值');
  process.exit(2);
}

const toolByName = new Map(REGISTRY.tools.map((t) => [t.name, t]));

// ---- argv 渲染 -------------------------------------------------------------

function placeholder(value) {
  const m = typeof value === 'string' && value.match(/^\{\{(\w+)\}\}$/);
  return m ? m[1] : null;
}

function renderNode(node, args) {
  if (typeof node === 'string') {
    const key = placeholder(node);
    if (!key) return node;
    const v = args[key];
    return v === undefined || v === null || v === '' ? null : String(v);
  }
  if (Array.isArray(node)) {
    const parts = node.map((n) => renderNode(n, args));
    return parts.some((p) => p === null) ? null : parts;
  }
  return null;
}

function buildArgv(tool, args) {
  const out = [];
  for (const node of tool.argv) {
    if (node && typeof node === 'object' && !Array.isArray(node) && node.when) {
      const v = args[node.when];
      if (v !== undefined && v !== null && v !== 0 && v !== false) out.push(...node.argv);
      continue;
    }
    const rendered = renderNode(node, args);
    if (rendered === null) continue;
    if (Array.isArray(rendered)) out.push(...rendered);
    else out.push(rendered);
  }
  return out;
}

// ---- 派生参数 ---------------------------------------------------------------

let workDir = null;
function prepareArgs(tool, input) {
  const args = { ...input };

  if (Array.isArray(args.shape)) args.shape_csv = args.shape.join(',');
  if (args.limit === undefined) args.limit = 20;

  if (tool.writes_request_file) {
    workDir ??= mkdtempSync(path.join(tmpdir(), 'rvbench-mcp-'));
    const file = path.join(workDir, `request-${process.pid}-${Date.now()}.json`);
    writeFileSync(file, JSON.stringify(args.request, null, 2));
    args.request_file = file;
  }
  return args;
}

// ---- 调用 CLI ---------------------------------------------------------------

function runCli(argv) {
  return new Promise((resolve) => {
    const full = [...(BASE ? ['--base', BASE] : []), ...argv];
    const child = spawn(process.execPath, [LAUNCHER, ...full], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (b) => (stdout += b));
    child.stderr.on('data', (b) => (stderr += b));

    // submit --wait 可能到 30 分钟，其余 120s 足够。
    const limit = argv.includes('--wait') ? 35 * 60_000 : 120_000;
    const timer = setTimeout(() => child.kill('SIGKILL'), limit);

    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ code: 127, stdout, stderr: `${stderr}\n${error.message}` });
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

function toolResult(text, isError = false) {
  return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) };
}

async function callTool(name, input) {
  const tool = toolByName.get(name);
  if (!tool) return toolResult(`未知工具 ${name}`, true);

  const args = prepareArgs(tool, input ?? {});
  const argv = buildArgv(tool, args);
  log(`${name}: rvbench ${BASE ? `--base ${BASE} ` : ''}${argv.join(' ')}`);

  const { code, stdout, stderr } = await runCli(argv);

  // --json 契约：stdout 是单个 JSON。退出码非 0 时它仍是错误对象。
  let body;
  try {
    body = JSON.parse(stdout);
  } catch {
    const tail = (stderr || stdout).trim().split('\n').slice(-20).join('\n');
    return toolResult(`rvbench 退出码 ${code}，输出不是 JSON：\n${tail}`, true);
  }

  if (code !== 0) {
    const reason = body?.error?.code ?? body?.error ?? `退出码 ${code}`;
    return toolResult(JSON.stringify({ exit_code: code, reason, body }, null, 2), true);
  }
  return toolResult(JSON.stringify(body, null, 2));
}

// ---- JSON-RPC ---------------------------------------------------------------

async function dispatch(msg) {
  const { id, method, params } = msg;

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'rvbench', version: VERSION },
      },
    };
  }

  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        tools: REGISTRY.tools.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
        })),
      },
    };
  }

  if (method === 'tools/call') {
    const result = await callTool(params?.name, params?.arguments);
    return { jsonrpc: '2.0', id, result };
  }

  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };

  return { jsonrpc: '2.0', id, error: { code: -32601, message: `未实现的方法 ${method}` } };
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

// stdin 关闭时可能有 call 还在跑（submit --wait 尤其）。等在途请求清零再退出，
// 否则最后一条 tools/call 的结果会被 process.exit 吞掉。
let inflight = 0;
let closed = false;
let exiting = false;

function maybeExit() {
  if (!closed || inflight > 0 || exiting) return;
  exiting = true;
  if (workDir) rmSync(workDir, { recursive: true, force: true });
  process.exit(0);
}

rl.on('line', async (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON 解析失败' } });
    return;
  }
  if (msg.id === undefined) return; // 通知不需要响应

  inflight += 1;
  try {
    send(await dispatch(msg));
  } catch (error) {
    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: error.message } });
  } finally {
    inflight -= 1;
    maybeExit();
  }
});

rl.on('close', () => {
  closed = true;
  maybeExit();
});

const onSignal = () => {
  if (workDir) rmSync(workDir, { recursive: true, force: true });
  process.exit(0);
};
process.on('SIGINT', onSignal);
process.on('SIGTERM', onSignal);
