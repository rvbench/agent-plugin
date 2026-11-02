# JobRequest 字段

## 全集

| 字段 | 必填 | 取值 | 说明 |
|---|---|---|---|
| `backend` | 是 | `k1` / `k3` | 板卡族 |
| `kind` | 是 | `correctness` / `performance` | 作业类型 |
| `op` | 是 | `^[a-z][a-z0-9_]{0,47}$` | 算子名 |
| `shape` | 是 | 1–6 个正整数 | 张量形状 |
| `dtype` | 是 | `float32` / `float16` | 只支持这两种 |
| `seed` | 是 | 0–2147483647 | 输入生成种子 |
| `warmup` | 是 | 0–1000 | 预热次数 |
| `repetitions` | 是 | 1–1000 | 计时重复次数 |
| `timeout_secs` | 是 | 1–1800 | 单作业超时 |
| `implementation` | 二选一 | `triton` / `native-c` | 旧字段，当前线上只认这个 |
| `runtime` | 二选一 | 如 `spacemit-triton` | 新字段，wire 1.1.0 起 |
| `source` | 否 | ≤1 MiB | 候选源码 |
| `source_kind` | 否 | `c` / `python` / `triton` / `mlir` | 与 `runtime` 配套 |
| `entry` | 否 | 默认 `candidate` | 入口符号 |
| `client_request_id` | 否 | ≤64 字符 | 幂等键 |
| `attributes` | 否 | 任意对象 | 不参与调度 |

## 易错点一：`implementation` 与 `runtime` 不能混写

`JobRequest` 的 `additionalProperties` 是 `false`。旧 manager（wire 1.0.0）见到 `runtime` 会直接拒。

- 线上 manager 报 `protocol_version: "1.0.0"` → 只用 `implementation`。
- manager 升级到 wire 1.1.0 → 才能用 `runtime` + `source_kind` + `entry`。

`implementation` 到 `runtime` 的映射只有两条：

| `implementation` | `runtime` |
|---|---|
| `native-c` | `spacemit-ep` |
| `triton` | `spacemit-triton` |

## 易错点二：入口符号

worker 把 `source` 写成 `candidate.py` 或 `candidate.c`，然后按约定符号调用。**符号必须是 `candidate`**，否则编译过、链接失败。

```python
# triton：一个普通 Python 函数
def candidate(a, b):
    return a + b
```

```c
// native-c：签名固定
void candidate(const float* a, const float* b, float* out, int n) {
    for (int i = 0; i < n; i++) out[i] = a[i] + b[i];
}
```

## 幂等

同一个 `client_request_id` 重复提交，返回同一回执；摘要不同返回 409。

要「重跑」就用新的 id 或省略。要「保证不重复」就显式给一个。

**改完代码重跑时不要复用旧 id**，否则拿到的是旧结果。

## 两个完整例子

triton，correctness：

```json
{"implementation": "triton", "backend": "k3", "kind": "correctness",
 "op": "add", "shape": [1024, 1024], "dtype": "float32", "seed": 20261017,
 "warmup": 2, "repetitions": 5, "timeout_secs": 180,
 "source": "def candidate(a, b):\n    return a + b\n",
 "attributes": {"agent": "claude-code"}}
```

native-c，performance：

```json
{"implementation": "native-c", "backend": "k3", "kind": "performance",
 "op": "add", "shape": [4096, 4096], "dtype": "float32", "seed": 7,
 "warmup": 10, "repetitions": 50, "timeout_secs": 300,
 "source": "void candidate(const float*a,const float*b,float*out,int n){for(int i=0;i<n;i++)out[i]=a[i]+b[i];}\n"}
```
