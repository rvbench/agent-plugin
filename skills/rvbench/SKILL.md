---
name: rvbench
description: 在 rvbench 上提交和检查 RISC-V 算子评测。用户要把 kernel 跑上板、比较性能、查历史结果、读四级反馈（L1 存证 / L2 报告 / L3 日志），或问「这段代码在 K3 上怎么样」时使用。关键词：rvbench、bench、RISC-V、K3、K1、triton、llvm、kernel、算子评测、板端跑分、job_report、roi_trace。
license: Apache-2.0
compatibility: 需要 rvbench CLI（npx @rvbench/agent install）和到 manager 的网络访问；提交作业需要 RVBENCH_TOKEN
metadata:
  version: "0.2.0"
  requires_cli: ">=0.1.0"
  wire_protocol: "1.5.0"
  feedback_contract: "2.0"
---

# rvbench

你提交 `(op, shape, dtype, 源码)`，板端执行，返回可复核的证据。你负责把问题翻译成一次合法提交，并正确判读结果。

四类东西不要混：

| 东西 | 是什么 | 谁用 |
|---|---|---|
| `JobRequest` | 一次提交，带源码 | `control submit` / `rvb run` |
| `spec.json` | 评测集合同，定义 case 与判据 | `validate spec` |
| `JobRecord` | 服务端返回的执行记录 | `control get` |
| 四级反馈 | L1 存证 / L2 报告 / L3 日志 / L4 trace | `rvb result\|report\|logs` |

**契约 1.5.0 起 runtime 是唯一轴**：`JobRequest.runtime` 必填，没有隐式默认 runtime；
`implementation` 字段已删除，`native-c` 已改名 `llvm`（一次性切换，无别名、无双读）。
见到 `implementation` 或 `native-c` 就是过期文档或过期 manager。

## 0 自检

```sh
echo "${RVBENCH_BASE:-http://127.0.0.1:18800}"
rvbench --base "${RVBENCH_BASE:-http://127.0.0.1:18800}" control workers
```

`control workers` 在 auth=off 时匿名可读；auth=enforce 时返回 401，说明 base 指向了需要认证的路径，不要继续猜。

提交前必须有 token（auth=enforce 时）：

```sh
rvbench --base "$RVBENCH_BASE" auth status
```

`未登录` 时让用户去 manager 的 `/ui` 建个人访问令牌，然后 `export RVBENCH_TOKEN=rvb_...`。

## 1 判断能跑什么

这是最容易错的一步。**两级 ready 必须同时为真**。

```sh
rvbench --base "$RVBENCH_BASE" control workers
```

对每个 worker：

1. `online == true`
2. `worker.environment.ready == true` ← **worker 级**，为 false 时这台机器完全不接活
3. 在 `worker.runtimes[]` 里找 `ready == true` 的条目 ← **runtime 级**（1.5.0 起是数组，不是 `implementations` 映射）
4. 该条目的 `ops` 与 `dtypes` 就是能跑的组合

三级都过，才是可用组合。`runtimes[]` 里 `ready: true` 但 worker 级 `ready: false` 的**不能提交**——manager 不会派给它。

**没有声明 `runtimes[]` 的 worker 一律不可调度**（1.5.0 删除了隐式默认 runtime 路径）；它必须升级。

`worker.environment.error` 非空时，把首行原样告诉用户。那是探针失败的原因（缺包、编译不过），不要自己推测。

字段示例（1.5.0 形状）：

```json
{"worker": {"worker_id": "rvbench-worker-k3-1", "backend": "k3", "board_id": "K3-1-32G",
  "environment": {"ready": true},
  "runtimes": [{"id": "triton", "version": "0.3.1", "ready": true,
                "ops": ["add", "mm"], "dtypes": ["float32", "float16"],
                "source_kinds": ["triton", "python"]}]}}
```

## 2 写 JobRequest

最小可提交形状（契约 1.5.0）：

```json
{"runtime": "triton", "backend": "k3", "kind": "correctness",
 "op": "add", "shape": [1024, 1024], "dtype": "float32", "seed": 20261017,
 "warmup": 2, "repetitions": 5, "timeout_secs": 180,
 "source": "def candidate(a, b):\n    return a + b\n"}
```

规则：

- 源码入口符号必须是 `candidate`。triton 写成 `def candidate(...)`，C 写成 `void candidate(...)`。
- `runtime` 必填，可钉版本：`llvm` / `triton` / `triton@0.3.1`。取值与第 1 步查到的 `runtimes[].id` 对应。
- `source_kind` 省略时按 runtime 推断；C 源码配 `llvm` 要写 `"source_kind": "c"`。
- `shape` 是 int 数组，1–6 维；`dtype` 只有 `float32` / `float16`。`mm` 允许 rank 2 `[M,K]` 或 rank 3 `[M,K,N]`。
- `timeout_secs` 上限 1800。大 shape 先给足，别等超时再改。
- `attributes` 是 opaque metadata，**不参与调度**。约定键：`lane`（执行上下文）、`roi_trace`（见第 3 节）、`hidden_case`（隐藏用例脱敏标记）。

日常迭代用 `rvb`（免手写 JSON）：

```sh
rvb run candidate.py --runtime triton --op add --shape 1048576 --dtype float32 \
    --kind performance --warmup 5 --repetitions 20 --wait
```

## 3 ROI 门控（`--roi-trace`）

ROI 门控让 PMU 只覆盖 harness 的 enable/disable 窗口，不含 Python import / JIT / reference。
**这是 AND 门控**：worker 策略允许 **且** 请求显式带 `attributes.roi_trace=true`；不因 `hw.enabled` 自动门控。

```sh
rvb run candidate.py --runtime triton ... --roi-trace --wait
```

- 请求了但没触发 → `roi_gated: false` + `degradation_reason: roi_gate_not_triggered`，L1 如实报未门控，**不静默回退**。
- 只有 `roi_gated == true` 时 worker 才落 L4 `trace/` 包；默认连 `trace/` 目录都不建。
- **权限**：auth=enforce 下普通多租户用户开 `roi_trace` 返回 403，仅 admin 或自有私有 worker 可透传。
- **L4 只留 worker 本地磁盘**：Manager 不拉取、不存储、不提供任何 `/trace` HTTP 或 MCP 通道。

## 4 校验与提交

```sh
rvbench --base "$RVBENCH_BASE" validate spec ./spec.json
rvbench --base "$RVBENCH_BASE" validate results ./eval_results.json
rvbench --base "$RVBENCH_BASE" control submit job.json --wait
```

`validate spec` 输出 `VALID:` 或 `INVALID: N contract violation(s)`。`--require-ready` 时仍有 blocker 会退出 2。

`submit --wait` 轮询到终态：

| 退出码 | 含义 | 下一步 |
|---|---|---|
| 0 | 终态 `done` | 读结果 |
| 1 | 任一运行时错误：HTTP 非 2xx、合同校验失败、网络不可达 | 看 stderr 第一行 |
| 2 | 参数或用法错误 | 改命令或直接写 `runtime` |
| 3 | 终态非 `done` | 读 `state` 与 `error` |

`--wait` 最长轮询一小时，超时按 1 退出，作业仍可查询。

`HTTP 401` 是没配 token，重试不会好——回第 0 步设 `RVBENCH_TOKEN`。

## 5 读四级反馈

```sh
rvb result <job_id>                      # L1 不可变存证
rvb report <job_id>                      # L2 结构化诊断（定位问题首选，< 3 KiB）
rvb logs <job_id> --stage measure        # L3 分阶段原文（build|smoke|measure|observe）
rvb get <job_id>                         # 兼容视图：完整 JobRecord
```

- **L1 `result`**：`verdict` / `replay_spec` / `environment_fingerprint` / `metrics`（含分簇 `hw_summary`）。每次 attempt 一行，历史不被覆盖；`?attempt_id=` 查历史。
- **L2 `report`**：`error.code` / `error.location` / `error.hint` / `correctness.worst_samples` / `performance.bottleneck_hints`。**定位失败原因先看这个**，不要先拉几十 KB 的 L3 日志。
- **L3 `logs`**：按 `stage` × `stream` 分页，用 `next_offset` 续读。
- 隐藏用例（`attributes.hidden_case=true`）：L1 清空 `shape`/`seed`/`case`，L2 清空 `worst_samples`/`total_elements`/日志入口，**L3 一律 403**。`passed` / `mismatch_ratio` / `error.code` 保留用于判断是否失败。
- 没有 `/trace`：L4 只在 worker 本地磁盘上，Manager 与 MCP 都不提供。

## 6 判读

- `state: "done"` 只表示执行完成。**必须**再看 `evaluation.correct`。
- 通过 = `evaluation.correct: true` 且 `evaluation.status: "passed"`。
- `median_ms` 只在同一 `(backend, runtime, shape, dtype)` 内可比。跨组合的数字是不同实验。
- 报性能时带四元组：`k3 / triton / [1024,1024] / float32`。缺一个这个数字就没有意义。
- **跨硬件口径的数字不可比**。`hw_summary.roi_gated` 不同、`hw_spec` 不同、`privilege` 不同，就不是同一个实验——实测全进程计数 vs ROI 门控的 A100 IPC 差 6–7 倍（0.707 vs 0.105）。
- 硬件指标缺席走 `status` + `reason` + `value: null`：`unsupported`（硬件没这个计数器）/ `unavailable`（本次没采到）/ `insufficient`（读到了但不足以支撑派生）。**严禁把 null 当 0**。
- `phase_timings_seconds.queue_wait` 大而 `compiler` 小，说明瓶颈在排队不在编译。

## 7 回放与对比

```sh
rvb replay <job_id> --mode exact            # 锁定原 board/runtime；环境漂移返回 409 environment_drifted
rvb replay <job_id> --mode latest_runtime   # 放宽版本钉
rvb replay <job_id> --mode cross_board --backend k1
rvb compare <base_job> <target_job>
```

`compare` 先做口径校验（`op`/`shape`/`dtype`/`kind`/`board`/`runtime`/`cluster`/`hw_spec`/`hw_privilege`/`hw_roi_gated`），再给 delta。`comparable: false` 时**仍返回** `differences` 与已算出的 delta，由你决定是否采信——不要因为不可比就把整个响应丢掉。

回放会生成**新 job_id**（`client_request_id` 被清掉，否则幂等索引会返回旧作业、回放成空操作）。

## 8 错因

| 症状 | 分类 | 动作 |
|---|---|---|
| `INVALID:` | 合同 | 读第一条 violation，改对应字段 |
| 一直 `queued` | 不可调度 | 回第 1 步核对两级 ready 与 ops |
| `compilation.status: "failed"` | 编译 | 读 `rvb report` 的 `error.location`，或 L3 `build` 日志 |
| `evaluation.correct: false` | 数值 | 看 `rvb report` 的 `correctness.worst_samples`（top-8 失配坐标） |
| `state: "timeout"` | 超时 | 加 `timeout_secs`，或缩小 shape 定位问题 |
| `FEEDBACK_ARTIFACT_MISSING` | 反馈 | 作业存在但该层产物还没采集（终态落盘后 manager 才拉取），稍后重试 |
| `environment_drifted`（409） | 回放 | 集群已无匹配的 board+runtime 在线；改用 `latest_runtime` 或 `cross_board` |

`queued` 超过一分钟且队列里有别的任务在跑，基本就是第 1 步判断错了。

## 9 禁忌

- 不把 `done` 当成「通过」回复用户。
- 不跨 backend / runtime 比 `median_ms`；不跨硬件口径比 IPC。
- 不把 `value: null` 当 0 报给用户。
- 不改 `client_request_id` 重试同一个请求——那会变成两个 job。
- 不在没查 `control workers` 的情况下提交。不可调度的 job 会静默排队。
- 不替用户改源码语义（换 op、改 shape 掩盖数值错误）。
- 不去找 `/trace` 端点——它不存在，也不该存在。

## 参考

- `references/job-request.md` — 字段全集与两个易错点
- `references/results.md` — 结果字段与可比性
- `references/errors.md` — 常见失败与修法
