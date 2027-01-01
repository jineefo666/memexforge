# intent-gate-and-kernel-memory Specification

## Purpose

在执行前通过触发式意图归一化与指代消解门控消除口语省略与歧义，将不可丢失的结构化 Working Memory 纳入确定性执行内核持久化，并通过隔离的子代理上下文防止探索性噪音污染主对话。

## Requirements

### Requirement: Trigger-Based Intent Normalization and Clarification Gate
系统 SHALL 在执行内核前提供触发式意图门控。仅当用户输入包含指代省略、多模态附件、跨主题切换或高破坏性写操作时，门控才执行意图解析与指代消解；直白低风险指令 MUST 直接旁路以避免额外延迟。

#### Scenario: 简单直白指令旁路零额外模型调用
- **WHEN** 用户输入无指代词、无多模态附件且为低风险清晰指令（如“查看 package.json 的版本号”）
- **THEN** 意图门控 MUST 直接旁路至执行主循环，不得发起额外的意图解析模型请求

#### Scenario: 口语指代与多模态指令输出结构化意图帧
- **WHEN** 用户输入“按刚才那张图改一下第 4 页提到的这个接口”且会话中存在图片与文档资产
- **THEN** 门控 SHALL 输出结构化 `IntentFrame`，包含 `normalizedGoal`、`explicitConstraints`、`resolvedReferences`（映射提及词到具体 `asset_id`/代码路径）及 `ambiguityLevel`

#### Scenario: 高歧义或高风险操作触发低成本澄清
- **WHEN** `IntentFrame.ambiguityLevel` 为 `high` 且存在不可自动消解的目标冲突或破坏性变更
- **THEN** 系统 MUST 在执行写操作前中断并返回 1 至 2 个高信息量澄清问题，不得盲目修改文件或调用有副作用工具

#### Scenario: 意图门控异常时安全降级
- **WHEN** 意图解析模型超时、不可用或返回非法结构
- **THEN** 系统 MUST 记录诊断事件并安全降级回原始用户输入继续处理低风险请求，不得阻塞会话

### Requirement: Execution Kernel Working Memory Persistence
确定性执行内核 SHALL 将结构化 `WorkingMemorySnapshot`（当前活跃目标、不可丢失硬约束、已否定方案、活跃多模态资产引用表）作为权威状态的一部分并随事件日志持久化，确保进程崩溃、重连及多轮压缩后核心状态不漂移。

#### Scenario: 长对话多次压缩后保留初始硬约束
- **WHEN** 会话经历 50 轮对话与多次上下文压缩
- **THEN** `WorkingMemorySnapshot` 中记录的初始硬约束与已否定方案 MUST 完整保留在每次执行上下文中，约束遗忘率 SHALL 低于 5%

#### Scenario: 断线重连与崩溃恢复重建工作记忆
- **WHEN** 执行过程中服务端重启或客户端重连
- **THEN** 内核 MUST 从持久化事件日志与快照中精确恢复 `WorkingMemorySnapshot`，并通过状态投影向客户端下发一致快照

#### Scenario: 灰度开关支持平滑切流与回滚
- **WHEN** 运行时配置执行模式为 `off`、`shadow`、`canary` 或 `on`
- **THEN** 系统 SHALL 严格遵循模式隔离语义，`shadow` 模式 MUST NOT 触发额外工具副作用或外部写入，回滚 MUST 仅影响新建执行而不中途切换进行中的执行

### Requirement: Context-Isolated Subagent Exploration
探索型与高噪音任务（全仓扫描、长文档研读、多图比对）SHALL 在独立的子代理上下文中执行，主线程仅接收带证据引用的精炼结论，防止中间检索垃圾挤占主窗口。

#### Scenario: 子代理回传带证据引用的精炼结果
- **WHEN** 主线程委派子代理检索跨多个模块的调用关系或研读长文档
- **THEN** 子代理的全部中间文件读取与搜索轨迹 MUST 隔离在子上下文中，仅向主线程返回精炼结论、关键发现与可验证证据引用（文件路径/行号或 `asset_id`/页码）

#### Scenario: 主线程在子代理失败时保留可恢复信息
- **WHEN** 子代理因超时或预算耗尽未能完成全部探索
- **THEN** 子代理 SHALL 返回已完成的部分结论、未覆盖范围及失败原因，主线程不得因单个子代理失败而丢失既有工作记忆
