# 失败原因

先分清两代输出：

- **wire 1.5.0（当前）**：`preflight` 与 `JobRecord.admission.reason` 会给出结构化 `RejectReason`。
- **更早的 manager**：不返回 `RejectReason`。不可调度只表现为 `state` 长期停在 `queued`；
  执行失败表现为 `error` 字符串或 `compilation.status: "failed"`。

看到 `queued` 不动时，先回 SKILL 第 1 步核对两级 ready 与 `ops`，那是当前最可能的原因。

## RejectReason：准入/执行拒绝原因

提交前可判定（不消耗租约）：

| 值 | 触发条件 | 修法 |
|---|---|---|
| `BACKEND_MISMATCH` | 请求的 `backend` 不在该 worker 声明的范围 | 换 backend，或等该后端的 worker 上线 |
| `KIND_UNSUPPORTED` | `kind` 不在 runtime 声明的 `kinds[]` 里 | 换 runtime，或先只跑 correctness |
| `RUNTIME_NOT_INSTALLED` | worker 上没有这个 runtime 的工具链；**或 worker 没声明 `runtimes[]`**（1.5.0 起一律拒绝） | 换 runtime；或让 owner 升级 worker |
| `RUNTIME_NOT_READY` | runtime 已声明但 `ready:false`（探针未过） | 等 owner 修复；不要重试 |
| `SOURCE_KIND_UNSUPPORTED` | `source_kind` 与该 runtime 接受的方言不符 | triton 源码投 `triton`；C 源码投 `llvm` |
| `OP_UNSUPPORTED` | op 不在 runtime 的 `ops[]` 里 | 换 runtime，或换 op |
| `DTYPE_UNSUPPORTED` | dtype 不在 runtime 的 `dtypes[]` 里 | 换 dtype（通常 fp32 覆盖最广） |
| `VERSION_PINNED_MISSING` | 请求钉了 `runtime@x.y`，但没有 worker 声明该版本 | 去掉版本钉，用默认版本 |

## 执行期

| 值 | 触发条件 | 修法 |
|---|---|---|
| `ABI_MISMATCH` | 候选二进制的 ABI 与 runtime 声明不符 | 按 runtime 的 `entry.abi` 重新编译 |
| `TOOLCHAIN_FAILED` | 编译阶段工具链报错 | 读 `rvb report` 的 `error.location`，或 L3 `build` 日志第一个 `error:`；这是源码问题 |
| `TIMEOUT` | 超过 `timeout_secs` | 确认 shape 是否撑爆预算，再加 `timeout_secs` |
| `CONTEXT_BUSY` | 目标 context 被占满 | 等；或换 backend。不要立刻重试同一请求 |

## 四级反馈的错误码

| 码 | 触发条件 | 修法 |
|---|---|---|
| `FEEDBACK_ARTIFACT_MISSING` | 作业存在但该层产物还没采集 | 终态落盘后 manager 才拉取 L2/L3，稍后重试 |
| `COMPARE_JOB_NOT_FOUND` | `compare` 的某个 job_id 不存在或不属于当前身份 | 用 `rvb jobs` 核对两个 id |
| `environment_drifted`（409） | `exact` 回放时集群已无匹配的 board+runtime 在线 | 改用 `latest_runtime` 或 `cross_board`；不要悄悄换板子 |
| `403` on `/logs` | 作业是隐藏用例（`attributes.hidden_case=true`） | 原始日志可能打印 shape，一律不可读；改用 `rvb report` 看 `passed` / `mismatch_ratio` |
| `403` on `roi_trace` | auth=enforce 下普通多租户用户开 ROI 门控 | 去掉 `--roi-trace`，或跑在自有私有 worker 上 |

## 两个容易误判的情况

**`RUNTIME_NOT_READY` 不是「稍等就好」。** 它表示探针没通过，重试多少次都一样。换 runtime 或找 owner。

**`OP_UNSUPPORTED` 不等于「这个 op 不能跑」。** 它只说明**当前这个 runtime** 不支持。先看 `preflight.suggestions`，通常换个 runtime 就能跑。

**`done` + `correct: false` 是失败。** 不要报成「跑完了」。看 `rvb report` 的
`correctness.worst_samples`（top-8 失配坐标）定位。
