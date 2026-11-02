---
name: rvbench
description: 在 rvbench 上提交和检查 RISC-V 算子评测。用户要把 kernel 跑上板、比较性能、查历史结果，或问「这段代码在 K3 上怎么样」时使用。关键词：rvbench、bench、RISC-V、K3、K1、triton、kernel、算子评测、板端跑分。
license: Apache-2.0
compatibility: 需要 rvbench CLI（npx @rvbench/agent install）和到 manager 的网络访问；提交作业需要 RVBENCH_TOKEN
metadata:
  version: "0.1.0"
  requires_cli: ">=0.1.0"
---

# rvbench

你提交 `(op, shape, dtype, 源码)`，板端执行，返回可复核的证据。你负责把问题翻译成一次合法提交，并正确判读结果。

三类东西不要混：

| 东西 | 是什么 | 谁用 |
|---|---|---|
| `JobRequest` | 一次提交，带源码 | `control submit` |
| `spec.json` | 评测集合同，定义 case 与判据 | `validate spec` |
| `JobRecord` | 服务端返回的执行记录 | `control get` |

## 0 自检

```sh
echo "${RVBENCH_BASE:-http://127.0.0.1:18800}"
rvbench --base "${RVBENCH_BASE:-http://127.0.0.1:18800}" control workers
```

`control workers` 匿名可读。返回 401 说明 base 指向了需要认证的路径，不要继续猜。

提交前必须有 token：

```sh
rvbench --base "$RVBENCH_BASE" auth status
```

`未登录` 时让用户去 manager 的 `/ui` 建个人访问令牌，然后 `export RVBENCH_TOKEN=rvb_...`。

## 1 判断能跑什么

这是最容易错的一步。有两级 ready，必须同时为真。

```sh
rvbench --base "$RVBENCH_BASE" control workers
```

对每个 worker：

1. `online == true`
2. `worker.environment.ready == true` ← **worker 级**，为 false 时这台机器完全不接活
3. 在 `worker.environment.implementations` 里找 `ready == true` 的条目 ← **runtime 级**
4. 该条目的 `ops` 与 `dtypes` 就是能跑的组合

三级都过，才是可用组合。`implementations` 里 `ready: true` 但 worker 级 `ready: false` 的，**不能提交**——manager 不会派给它。

`worker.environment.error` 非空时，把首行原样告诉用户。那是探针失败的原因（缺包、编译不过），不要自己推测。

字段示例：

```json
{"worker": {"worker_id": "rvbench-worker-k3-1", "backend": "k3",
  "environment": {"ready": true,
    "implementations": {"triton": {"ready": true, "ops": ["add", "softmax"], "dtypes": ["float32", "float16"]}}}}}
```

## 2 写 JobRequest

最小可提交形状（legacy 字段，当前线上 manager 只认这套）：

```json
{"implementation": "triton", "backend": "k3", "kind": "correctness",
 "op": "add", "shape": [1024, 1024], "dtype": "float32", "seed": 20261017,
 "warmup": 2, "repetitions": 5, "timeout_secs": 180,
 "source": "def candidate(a, b):\n    return a + b\n"}
```

规则：

- 源码入口符号必须是 `candidate`。triton 写成 `def candidate(...)`，C 写成 `void candidate(...)`。
- `implementation` 取值 `triton` 或 `native-c`，与第 1 步查到的 runtime 名对应。
- `shape` 是 int 数组，1–6 维；`dtype` 只有 `float32` / `float16`。
- `timeout_secs` 上限 1800。大 shape 先给足，别等超时再改。
- 想标记来源就加 `"attributes": {"agent": "<你的名字>"}`。这个字段不参与调度。

## 3 校验与提交

```sh
rvbench --base "$RVBENCH_BASE" validate spec ./spec.json
rvbench --base "$RVBENCH_BASE" control submit job.json --wait
```

`validate spec` 输出 `VALID:` 或 `INVALID: N contract violation(s)`。`--require-ready` 时仍有 blocker 会退出 2。

`submit --wait` 轮询到终态：

| 退出码 | 含义 | 下一步 |
|---|---|---|
| 0 | 终态 `done` | 读结果 |
| 1 | 任一运行时错误：HTTP 非 2xx、合同校验失败、网络不可达 | 看 stderr 第一行 |
| 2 | 参数或用法错误（含 `--legacy` 无法反推 implementation） | 改命令或直接写 `implementation` |
| 3 | 终态非 `done` | 读 `state` 与 `error` |

`--wait` 最长轮询一小时，超时按 1 退出，作业仍可查询。

`HTTP 401` 是没配 token，重试不会好——回第 0 步设 `RVBENCH_TOKEN`。

## 4 读结果

```sh
rvbench --base "$RVBENCH_BASE" control get <job_id>
rvbench --base "$RVBENCH_BASE" control jobs
```

`get` 返回完整 `JobRecord`，含 `logs`。日志可能几十 KB，只读尾部。

## 5 判读

- `state: "done"` 只表示执行完成。**必须**再看 `evaluation.correct`。
- 通过 = `evaluation.correct: true` 且 `evaluation.status: "passed"`。
- `median_ms` 只在同一 `(backend, implementation, shape, dtype)` 内可比。跨组合的数字是不同实验。
- 报性能时带四元组：`k3 / triton / [1024,1024] / float32`。缺一个这个数字就没有意义。
- `phase_timings_seconds.queue_wait` 大而 `compiler` 小，说明瓶颈在排队不在编译。

## 6 错因

| 症状 | 分类 | 动作 |
|---|---|---|
| `INVALID:` | 合同 | 读第一条 violation，改对应字段 |
| 一直 `queued` | 不可调度 | 回第 1 步核对两级 ready 与 ops |
| `compilation.status: "failed"` | 编译 | 读 `logs` 里第一个 `error:`，改源码 |
| `evaluation.correct: false` | 数值 | 看 `evaluation.details` 的容差与不匹配位置 |
| `state: "timeout"` | 超时 | 加 `timeout_secs`，或缩小 shape 定位问题 |

`queued` 超过一分钟且队列里有别的任务在跑，基本就是第 1 步判断错了。

## 7 禁忌

- 不把 `done` 当成「通过」回复用户。
- 不跨 backend / implementation 比 `median_ms`。
- 不改 `client_request_id` 重试同一个请求——那会变成两个 job。
- 不在没查 `control workers` 的情况下提交。不可调度的 job 会静默排队。
- 不替用户改源码语义（换 op、改 shape 掩盖数值错误）。

## 参考

- `references/job-request.md` — 字段全集与两个易错点
- `references/results.md` — 结果字段与可比性
- `references/errors.md` — 常见失败与修法
