#!/usr/bin/env node
// MCP 入口。真正的实现在 mcp/server.mjs（ESM），这里只做 CJS -> ESM 的转发。
'use strict';

import(require('node:url').pathToFileURL(require('node:path').join(__dirname, '..', 'mcp', 'server.mjs')))
  .catch((error) => {
    process.stderr.write(`rvbench-mcp: 启动失败 ${error.message}\n`);
    process.exit(1);
  });
