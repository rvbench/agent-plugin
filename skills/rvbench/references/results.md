# 结果判读

## 三个层次，别混

| 层次 | 看什么 | 含义 |
|---|---|---|
| 执行完成 | `state == "done"` | 板端跑完了。**不代表对** |
| 数值正确 | `evaluation.correct == true` 且 `evaluation.status == "passed"` | 与基线在容差内一致 |
| 可比较 | `(backend, implementation, shape, dtype)` 四元组相同 | 这个 `median_ms` 才能和别的数字放在一起 |

`done` + `correct: false` 是**失败**，不是「部分成功」。回复用户时不能说「跑完了」就结束。

## JobRecord 里该读的字段

```json
{
  "state": "done",
  "compilation": {"status": "passed", "details": {}, "artifacts": []},
  "evaluation":  {"status": "passed", "details": {}, "artifacts": []},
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
- **不要跨 backend / implementation 比 `median_ms`**。K3 的 triton 和 K1 的 native-c 是两个实验。
- 提速比 = `reference_median_ms / median_ms`。报的时候带四元组。

## 历史结果

`/results` 返回的是账本行，不是完整 JobRecord：

```json
{"job_id":"…","backend":"k3","implementation":"triton",
 "op":"add","shape":[1024,1024],"dtype":"float32","state":"done",
 "compilation_status":"passed","evaluation_status":"passed","correct":true,
 "median_ms":0.0171,"reference_median_ms":0.0168,"source_sha256":"…"}
```

新版本 manager（wire 1.1.0 起）会把 `implementation` 换成 `runtime: {id, version}`。两个字段含义相同，看哪个存在用哪个。

要完整日志就按 `job_id` 再查一次 `control get`。

`source_sha256` 相同 = 同一份源码。要确认两次提交是不是真的改了代码，用这个字段，不要看时间戳。
