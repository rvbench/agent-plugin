---
name: rvbench
description: 在 rvbench 上提交、查询和判读 RISC-V 算子评测。用户要跑 kernel、比较性能、查历史结果，或问「这段代码在板上怎么样」时使用。
requires_cli: ">=0.2.0"
---

# rvbench

你提交 `(op, shape, dtype, 源码)`，板端执行，返回可复核的证据。你负责把问题翻译成一次合法的提交，并正确判读结果。

所有命令都加 `--json`：stdout 只有 JSON，人类提示走 stderr。不要解析 stderr。

## 0 先自检

```sh
rvbench doctor --json
```

`ok:false` 时按 `hint` 修，不要继续。缺 token 时让用户去 `https://rvbench.hk.c4y.dev/ui` 建 PAT，然后 `export RVBENCH_TOKEN=rvb_...`。

命令不存在（`unknown subcommand`）说明 CLI 版本低于 0.2：`npx @rvbench/agent@latest install --force`。

## 1 查能跑什么

```sh
rvbench control capabilities --json --op softmax
```

返回 `targets[]`，每项是 `(backend, runtime, dtypes, kinds, slots, ready)`。`ready:false` 或 `slots:0` 的不要选。

没有可用 target：换 backend，或降 dtype，不要硬提交。

## 2 校验本地 spec

```sh
rvbench validate spec ./spec.json --json
```

`valid:false` 时读 `errors[].pointer`（JSON Pointer），改对应字段后重跑。不要凭猜测改别处。

## 3 预检

```sh
rvbench control preflight --json --op softmax --dtype float16 --backend k3
```

`admissible:false` 时读 `reason`，它是 `RejectReason` 枚举值；再看 `suggestions` 拿可行组合。一次调用就该拿到答案，不要靠提交试错。

## 4 提交

```sh
rvbench control submit job.json --json --wait
```

`--wait` 轮询到终态。退出码：

| 码 | 含义 | 下一步 |
|---|---|---|
| 0 | 终态 `done` | 读结果 |
| 2 | 参数错误 | 看 stderr 的字段名 |
| 3 | 终态非 `done` | 读 `state` 与 `error` |
| 4 | 网络/服务不可达 | 重试一次；仍失败则停 |
| 5 | 合同校验失败 | `validate spec` |

## 5 读结果

```sh
rvbench control results --json --op softmax --limit 5
```

## 判读

- `done` 只表示执行完成。**必须**看 `evaluation.correct`。
- 通过 = `evaluation.correct:true` 且 `evaluation_status:"passed"`。
- `median_ms` 只在同一 `(backend, runtime, shape, dtype)` 内可比。跨组合的数字是不同实验，不要放在一句话里比较。
- `reference_median_ms` 是同一 case 的基线，不是别的板子的数字。
- 报性能时带上 `(backend, runtime, shape, dtype)` 四元组，否则这个数字没有意义。

## 错因 → 动作

| 症状 | 分类 | 动作 |
|---|---|---|
| 退出码 5 / `INVALID` | 合同 | `validate spec --json` 拿 pointer，改字段 |
| `compilation.status:"failed"` | 编译 | 读 `logs` 里第一个 `error:`，改源码；不要改 spec 绕过 |
| `evaluation.correct:false` | 数值 | 看 `evaluation.details` 的容差与首个不匹配索引；不要改 shape 掩盖 |
| `state:"timeout"` | 超时 | 先确认 `timeout_secs` 是否被 shape 撑爆，再加预算 |
| `admission.status:"waiting"` | 排队 | 看 `waiting_on`；不要重复提交 |

## 禁忌

- 不自己算 tolerance。服务端判定才是权威。
- 不跨 backend / runtime 比 `median_ms`。
- 不改 `client_request_id` 重试同一个请求——那会变成两个 job。要幂等就复用同一个 id。
- 不在没跑 `preflight` 的情况下批量提交。队列上限 1000，且不可调度的 job 会停在 `queued`。
- 不把 `done` 当成「通过」回复用户。

## 参考

- `references/errors.md` — 12 个 `RejectReason` 的成因与修法
- `references/results.md` — 结果字段、容差、可比性
- `references/recipes.md` — 常见任务的完整命令
