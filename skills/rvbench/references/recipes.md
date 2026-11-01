# 常见任务的完整命令

## 跑一个新 kernel

```sh
rvbench doctor --json
rvbench control capabilities --json --op softmax --dtype float32
rvbench validate spec ./spec.json --json
rvbench control preflight --json --op softmax --dtype float32 --backend k3
rvbench control submit job.json --json --wait
rvbench control get <job_id> --json
```

`job.json` 最小形状：

```json
{"backend":"k3","kind":"correctness","op":"softmax","shape":[1024,1024],
 "dtype":"float32","seed":0,"warmup":5,"repetitions":20,"timeout_secs":120,
 "runtime":"spacemit-triton","source_kind":"triton","entry":"candidate",
 "source":"…源码…"}
```

## 只跑性能

`kind` 改 `performance`，其余不变。性能作业通常比 correctness 慢，`timeout_secs` 给足。

## 查某 op 最近 5 条

```sh
rvbench control results --json --op softmax --state done --limit 5
```

按 `submitted_at` 倒序。要看日志就再 `get` 一次。

## 改了代码，重跑并对比

```sh
rvbench control submit job.json --json --wait
rvbench control results --json --op softmax --limit 2
```

比 `source_sha256` 确认代码真的变了，比 `median_ms` 看性能，比 `correct` 看没跑崩。

**不要**用同一个 `client_request_id` 提交改动后的代码——那会命中幂等，返回旧回执。

## 任务卡在 queued

```sh
rvbench control get <job_id> --json
```

看 `admission`：

- `status:"waiting"` + `waiting_on.backends` 非空 → 该 backend 没有在线 worker。等，或换 backend。
- `status:"rejected"` + `reason` → 查 `references/errors.md` 对应行。

不要重复提交。`queued` 的 job 还在队列里，重复提交只会多一个同样卡住的 job。

## 取消

```sh
rvbench control cancel <job_id> --json
```

只能取消未运行的任务。已经在跑的任务取消会返回冲突，等它自然结束。
