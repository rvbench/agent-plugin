# rvbench agent plugin

rvbench 的 agent 接入层。装完就有 `rvbench` 命令和 `rvbench` skill，本地不需要源码、不需要 cargo。

```sh
npx @rvbench/agent install
export RVBENCH_BASE=https://rvbench.hk.c4y.dev
rvbench --base "$RVBENCH_BASE" control workers
```

## 这个包装了什么

| 组件 | 作用 | 形态 |
|---|---|---|
| `rvbench` | 控制面客户端：提交、查询、校验 | 官方发布的单文件二进制，按平台取 |
| `skills/rvbench` | 教 agent 怎么用、怎么判读、什么时候别用 | Agent Skill，软链进宿主目录 |
| `.claude-plugin/plugin.json` | Claude Code 插件清单 | JSON |
| `rvbench-mcp` | 把 tool call 翻译成 `rvbench` 的 argv（实验） | Node 单文件，零依赖 |

三者共用一份实现：**HTTP 请求、合同校验、凭据解析都在 Rust 二进制里**。MCP 不重写客户端，skill 不内嵌 HTTP 细节。

## 为什么仓里没有源码

源码在 [`rvbench-cli`](https://github.com/rvbench/rvbench-cli)。这个仓只放产物清单（`manifest.json`）、启动器和 skill。

这样做的理由：

- 用户侧零构建。`npx` 一条命令，不需要 Rust 工具链。
- 只有一份合同实现。两份客户端必然漂移，而漂移在「评测基础设施」里是最贵的 bug。
- 发版由 `rvbench-cli` 的 tag 驱动，插件版本永远等于 CLI 版本，不存在「插件 0.3 配 CLI 0.1」这种组合。

**不要往这个仓加 `Cargo.toml` 或 `.rs`。** 需要新能力就先给 CLI 加子命令，两层一起得到。

## Skill

`skills/rvbench/` 符合 Agent Skills 规范：`name` 等于父目录名，`description` 说明何时触发，正文只写可执行的命令与判据。

```
skills/rvbench/
├─ SKILL.md              五步流程 + 判读 + 禁忌
└─ references/
   ├─ job-request.md     字段全集与两个易错点
   ├─ results.md         结果字段与可比性
   └─ errors.md          失败原因
```

```sh
npm run verify:skill      # 校验 frontmatter、name/目录一致、引用文件存在
```

装到哪些宿主：探测 `~/.claude/skills`、`~/.codex/skills`、`~/.workbuddy/skills`、`~/.agents/skills`、`~/.cursor/skills`，只链到已存在的目录。

Skill 里的命令都是当前 CLI 真实存在的。`--json`、`doctor`、`preflight` 还没做，所以不在 skill 里出现。

## 安装

```sh
npx @rvbench/agent install          # 下二进制 + 软链 skill
npx @rvbench/agent install --force  # 覆盖已有
node scripts/install.mjs --no-skill # 只装二进制
```

`install` 做三件事：按 `platform-arch` 取 artifact、校验 sha256、把 `skills/rvbench` 软链进探测到的宿主目录（`~/.claude/skills`、`~/.codex/skills`、`~/.workbuddy/skills`、`~/.agents/skills`、`~/.cursor/skills`）。探测不到就打印手动路径，不替你造目录。

Windows 用 `junction`，因为 `ln -s` 在 Git Bash 里会退化成空目录。

离线或内网：

```sh
RVBENCH_LOCAL_BIN=/path/to/rvbench node scripts/install.mjs --force
```

## 凭据

token 只能由人创建：打开 `https://rvbench.hk.c4y.dev/ui` → 账号 → 个人访问令牌。

```sh
export RVBENCH_TOKEN=rvb_...        # 临时
rvbench auth login                  # 或走 GitHub device flow，写 ~/.config/rvbench/credentials
```

优先级：`RVBENCH_TOKEN` > 凭据文件对应 host 段 > 匿名。读接口（`/results`、`/leaderboard`、`/cluster/workers`）匿名可用，只有提交需要 token。

## MCP（实验）

> **正式形态在 manager 里，不在这个包。** MCP 的 Streamable HTTP 传输是服务端接口：`POST /mcp`，纯 JSON 响应，不用 SSE。那样用户零安装，工具也能直接调 manager 内部函数。
>
> 这里的 stdio 壳是 v0 试验件，用来先钉住工具定义。manager 提供 `/mcp` 后，`mcp/` 与 `bin/mcp.js` 删除。

```json
{
  "mcpServers": {
    "rvbench": {
      "command": "npx",
      "args": ["-y", "@rvbench/agent", "mcp", "--base", "https://rvbench.hk.c4y.dev"],
      "env": { "RVBENCH_TOKEN": "rvb_..." }
    }
  }
}
```

工具：`capabilities`、`preflight`、`submit`、`job`、`cancel`、`results`、`validate_spec`。全部落到 CLI 子命令，MCP 里没有 HTTP 客户端。

有 shell 的宿主优先用 skill 调 CLI。`validate_spec` 只能在本地做——manager 没有你的文件。

## 版本

`manifest.json` 是唯一事实：

```json
{"plugin_version":"0.1.0","cli_version":"0.2.0","wire_version":"1.1.0","artifacts":{...}}
```

`rvbench doctor` 报三种漂移：CLI 落后于 manifest、wire 版本与服务端不符、skill 版本与 CLI 不符。**wire 不符时拒跑**——旧 manager 会因 `additionalProperties:false` 拒掉 `runtime` 字段。

## 开发

```sh
node scripts/install.mjs --force        # 无产物时会提示先发 CLI release
node mcp/server.mjs                     # 直接起 MCP，用 stdin 喂 JSON-RPC
node --test tests/                      # 需要 vendor/ 下有二进制
```

`sync.yml` 监听 `rvbench-cli` 的新 tag：拉五平台产物 → 算 sha256 → 写 `manifest.json` → 打同名 tag → `npm publish`。

## 许可

Apache-2.0
