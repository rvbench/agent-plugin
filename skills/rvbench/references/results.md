# 结果判读

## 三个层次，别混

| 层次 | 看什么 | 含义 |
|---|---|---|
| 执行完成 | `state == "done"` | 板端跑完了。**不代表对** |
| 数值正确 | `evaluation.correct == true` 且 `evaluation.status == "passed"` | 与基线在容差内一致 |
| 可比较 | `(backend, runtime, shape, dtype)` 四元组相同 **且** 硬件口径相同 | 这个 `median_ms` 才能和别的数字放在一起 |

`done` + `correct: false` 是**失败**，不是「部分成功」。回复用户时不能说「跑完了」就结束。

## 四级反馈各看什么

| 层 | 命令 | 用途 |
|---|---|---|
| L1 | `rvb result <id>` | 不可变存证：verdict / replay_spec / environment_fingerprint / metrics |
| L2 | `rvb report <id>` | 结构化诊断（**定位问题首选**，< 3 KiB） |
| L3 | `rvb logs <id> --stage measure` | 分阶段原始日志（build / smoke / measure / observe） |
| L4 | 无 HTTP / MCP 通道 | 只在 worker 本地磁盘；`trace export` 由 worker 侧 CLI 导出 |

**先看 L2，不要先拉 L3。** L2 一次调用就能定位编译错误位置、数值失配坐标与瓶颈提示；
L3 日志可能几十 KB，只在 L2 不够时按 stage 拉。

## JobRecord 里该读的字段

```json
{
  "state": "done",
  "compilation": {"status": "passed", "details": {}, "artifacts": []},
  "evaluation":  {"status": "passed", "details": {}, "artifacts": [], "hardware": {}},
  "error": null,
  "logs": "…",
  "phase_timings_seconds": {"compiler": 1.4, "evaluator": 2.1, "queue_wait": 0.3}
}
```

- `compilation.status` 与 `evaluation.status` 取值：`passed` / `failed` / `skipped` / `not_required`。
- `evaluation.details` 是自由形状，由执行侧的 evaluator 决定。**不要假设固定键名**，先看一次实际返回再下结论。
- `logs` 可能几十 KB。读尾部，不要整段塞进上下文。
- `phase_timings_seconds.queue_wait` 大而 `compiler` 小，说明瓶颈在排队不在编译。

## 性能数字

- `median_ms` 是本次执行的 median。`reference_median_ms` 是同一 case 的基线。
- 两个数放在一起才是结论：`0.0171 ms vs 基线 0.0168 ms`。
- **不要跨 backend / runtime 比 `median_ms`**。K3 的 triton 和 K1 的 llvm 是两个实验。
- 提速比 = `reference_median_ms / median_ms`。报的时候带四元组。
- L1 的 `metrics.candidate_ms.median` 是**唯一权威延迟**（统一 `median`，不存在 `p50` 别名）。

## 硬件口径：不可比就别说「提升」

实测依据：K3 上全进程计数 vs ROI 门控的 A100 IPC 相差 **6–7 倍**（0.707 vs 0.105）。
把两者放同一张榜或同一个对比里，"IPC 0.105" 会被排到 "0.707" 后面，看起来像算法更差，
实际只是口径不同。

比较前必须一致的口径（L1 `environment_fingerprint` + `metrics.hw_summary`）：

| 字段 | 含义 | 不一致的后果 |
|---|---|---|
| `hw_roi_gated` | PMU 是否只覆盖 enable/disable 窗口 | 差 6–7 倍 |
| `hw_spec` | 计数器规格 | 事件集合不同 |
| `hw_privilege` | `root` / `user` | 能否读内核态计数 |
| `cluster` | 采样簇（A100 / X100） | 两种核不可比 |
| `stability` | `stable` / `warning` / `unstable` | `unstable` 不入榜 |

`rvb compare` 会做这个校验并返回 `comparable` + `differences`；`comparable: false` 时
**仍返回**已算出的 delta，由你决定是否采信。

## 硬件指标的缺席协议

字段级 `status` + `reason` + `value`，四态：

| status | 含义 | value |
|---|---|---|
| `ok` | 可按通用阈值判读 | 数字 |
| `unsupported` | 硬件没有这个计数器 | `null` |
| `unavailable` | 本次没采到（perf 缺失 / 权限 / 超预算） | `null` |
| `insufficient` | 计数器存在且读到了，但不足以支撑派生（分母为 0、样本轮数不足） | `null` |

**严禁把 `null` 当 0 报给用户。** 只有 `status == "ok"` 的指标能触发瓶颈提示；
把「测不了」当成「算子有瓶颈」是误导。

## 历史结果

`/results` 返回的是账本行，不是完整 JobRecord：

```json
{"job_id":"…","backend":"k3","runtime":{"id":"triton","version":"0.3.1"},
 "op":"add","shape":[1024,1024],"dtype":"float32","state":"done",
 "compilation_status":"passed","evaluation_status":"passed","correct":true,
 "median_ms":0.0171,"reference_median_ms":0.0168,"source_sha256":"…"}
```

要完整日志就按 `job_id` 再查一次 `rvb get`。

`source_sha256` 相同 = 同一份源码。要确认两次提交是不是真的改了代码，用这个字段，不要看时间戳。

`rvb result <id> --attempt-id <attempt>` 查历史 attempt；L1 每次 attempt 一行，**历史绝不被覆盖**。
