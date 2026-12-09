# JobRequest 字段

> 契约 1.5.0：`runtime` 是**必填**的唯一实现轴。`implementation` 字段已删除，
> `native-c` / `spacemit-ep` / `spacemit-triton` 已一次性改名为 `llvm` / `triton`
> （无别名、无双读、无历史迁移）。见到旧名字就是过期文档或过期 manager。

## 全集

| 字段 | 必填 | 取值 | 说明 |
|---|---|---|---|
| `runtime` | **是** | `llvm` / `triton`，可钉 `triton@0.3.1` | 唯一实现轴；1.5.0 起无隐式默认 |
| `backend` | 是 | `k1` / `k3` | 板卡族（开放 id，新芯片用 `<vendor>-<chip>`） |
| `kind` | 是 | `func` / `correctness` / `performance` | 作业类型 |
| `op` | 是 | `^[a-z][a-z0-9_]{0,47}$` | 算子名 |
| `shape` | 是 | 1–6 个正整数 | 张量形状；`mm` 允许 rank 2 `[M,K]` 或 rank 3 `[M,K,N]`，`mv` 仍 rank 2 |
| `dtype` | 是 | `float32` / `float16` | 只支持这两种 |
| `seed` | 是 | 0–2147483647 | 输入生成种子 |
| `warmup` | 是 | 0–1000 | 预热次数 |
| `repetitions` | 是 | 1–1000 | 计时重复次数 |
| `timeout_secs` | 是 | 1–1800 | 单作业超时 |
| `source` | 否 | ≤1 MiB | 候选源码 |
| `source_kind` | 否 | `c` / `python` / `triton` / `mlir` | 省略时按 runtime 推断 |
| `entry` | 否 | 默认 `candidate` | 入口符号 |
| `client_request_id` | 否 | ≤64 字符 | 幂等键 |
| `suite` / `case` | 否 | ≤64 / ≤96 字符 | 判据引用的 suite / case id |
| `attributes` | 否 | 任意对象 | **不参与调度**的 opaque metadata |

## `attributes` 的约定键

`attributes` 在契约里是 `additionalProperties: true` 的自由对象，但下面几个键有跨端语义：

| 键 | 类型 | 语义 |
|---|---|---|
| `lane` | string | 执行上下文 / 簇 id（写进 worker 的调度提示） |
| `roi_trace` | bool | 请求 ROI 门控；worker 侧是 **AND 门控**（策略允许 且 显式请求） |
| `hidden_case` | bool | 隐藏用例标记：L1 清 `shape`/`seed`/`case`，L2 清 `worst_samples`/`total_elements`/日志入口，L3 一律 403 |
| `replayed_from` / `replay_mode` / `board_id` | string | `/replay` 写入的血缘与 `exact` 回放的板卡钉 |

## 易错点一：没有 `runtimes[]` 的 worker 不可调度

1.5.0 删除了"隐式默认 runtime"路径：`worker_supports_request` 对不声明 `runtimes[]` 的 worker
一律返回 false，它必须升级。请求侧也必须给 `runtime`——省略不会回退到任何默认值。

## 易错点二：入口符号

worker 把 `source` 写成 `candidate.py` 或 `candidate.c`，然后按约定符号调用。**符号必须是 `candidate`**，否则编译过、链接失败。

```python
# triton：一个普通 Python 函数
def candidate(a, b):
    return a + b
```

```c
// llvm：签名固定（读 rvbench_case.h）
#include "rvbench_case.h"

void candidate(const rvbench_case *c) {
    const float *a = (const float *)c->inputs[0];
    const float *b = (const float *)c->inputs[1];
    float *out = (float *)c->outputs[0];
    for (int64_t i = 0; i < c->elements; ++i) out[i] = a[i] + b[i];
}
```

## 幂等

同一个 `client_request_id` 重复提交，返回同一回执；摘要不同返回 409。

要「重跑」就用新的 id 或省略。要「保证不重复」就显式给一个。

**改完代码重跑时不要复用旧 id**，否则拿到的是旧结果。

**回放必须清掉 `client_request_id`**（`/replay` 内部已处理）——否则幂等索引会返回旧作业，回放成空操作。

## 两个完整例子

triton，correctness：

```json
{"runtime": "triton", "backend": "k3", "kind": "correctness",
 "op": "add", "shape": [1024, 1024], "dtype": "float32", "seed": 20261017,
 "warmup": 2, "repetitions": 5, "timeout_secs": 180,
 "source": "def candidate(a, b):\n    return a + b\n",
 "attributes": {"agent": "claude-code"}}
```

llvm，performance + ROI 门控：

```json
{"runtime": "llvm", "backend": "k3", "kind": "performance", "source_kind": "c",
 "op": "add", "shape": [4096], "dtype": "float32", "seed": 7,
 "warmup": 3, "repetitions": 10, "timeout_secs": 300,
 "source": "#include \"rvbench_case.h\"\nvoid candidate(const rvbench_case *c){...}\n",
 "attributes": {"roi_trace": true}}
```
