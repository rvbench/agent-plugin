# 失败原因

先分清两代输出：

- **当前线上（manager wire 1.0.0）**：不返回 `RejectReason`。不可调度只表现为 `state` 长期停在 `queued`；执行失败表现为 `error` 字符串或 `compilation.status: "failed"`。
- **wire 1.1.0 起**：`preflight` 与 `JobRecord.admission.reason` 会给出下表的值。

看到 `queued` 不动时，先回 SKILL 第 1 步核对两级 ready 与 `ops`，那是当前最可能的原因。

## RejectReason：12 个准入/执行拒绝原因

提交前可判定（不消耗租约）：

| 值 | 触发条件 | 修法 |
|---|---|---|
| `BACKEND_MISMATCH` | 请求的 `backend` 不在该 worker 声明的范围 | 换 backend，或等该后端的 worker 上线 |
| `KIND_UNSUPPORTED` | `kind`（correctness / performance）不在 runtime 声明的 kinds 里 | 换 runtime，或先只跑 correctness |
| `RUNTIME_NOT_INSTALLED` | worker 上没有这个 runtime 的工具链 | 换 runtime；或让 owner 在 worker 上装 |
| `RUNTIME_NOT_READY` | runtime 已声明但 `ready:false`（探针未过） | 等 owner 修复；不要重试 |
| `SOURCE_KIND_UNSUPPORTED` | `source_kind` 与该 runtime 接受的方言不符 | triton 源码投 triton runtime；C 源码投 native-c |
| `OP_UNSUPPORTED` | op 不在 runtime 的 `ops[]` 里 | 换 runtime，或换 op |
| `DTYPE_UNSUPPORTED` | dtype 不在 runtime 的 `dtypes[]` 里 | 换 dtype（通常 fp32 覆盖最广） |
| `VERSION_PINNED_MISSING` | 请求钉了 `runtime@x.y`，但没有 worker 声明该版本 | 去掉版本钉，用默认版本 |

## 执行期

| 值 | 触发条件 | 修法 |
|---|---|---|
| `ABI_MISMATCH` | 候选二进制的 ABI 与 runtime 声明不符 | 按 runtime 的 `entry.abi` 重新编译 |
| `TOOLCHAIN_FAILED` | 编译阶段工具链报错 | 读 `logs` 第一个 `error:`；这是源码问题，不是配置问题 |
| `TIMEOUT` | 超过 `timeout_secs` | 确认 shape 是否撑爆预算，再加 `timeout_secs` |
| `CONTEXT_BUSY` | 目标 context 被占满 | 等；或换 backend。不要立刻重试同一请求 |

## 两个容易误判的情况

**`RUNTIME_NOT_READY` 不是「稍等就好」。** 它表示探针没通过，重试多少次都一样。换 runtime 或找 owner。

**`OP_UNSUPPORTED` 不等于「这个 op 不能跑」。** 它只说明**当前这个 runtime** 不支持。先看 `preflight.suggestions`，通常换个 runtime 就能跑。
