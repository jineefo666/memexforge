# context-assembly-and-budget Specification

## Purpose

提供支持中文与多模态消息的相关性剪枝、前缀缓存友好（Prefix-Cache-Safe）的单一权威上下文装配机制，以及确定性的五槽位 Token 预算治理与大载荷外部化卸载能力，避免长对话触发失忆与注意力稀释。

## Requirements

### Requirement: CJK and Multimodal-Aware Relevance Pruning
相关性评分与剪枝机制 SHALL 完整保留中文（CJK）语义词项、数字及技术标识符（如文件路径、下划线/连字符标识符），并且 MUST 对数组型多模态或工具消息提取结构化文本投影，不得将其视为空内容或计为 0 token。

#### Scenario: 中文长对话剪枝保留相关历史消息
- **WHEN** 用户在中文长对话中追问与第 3 轮某业务约束相关的问题，且上下文触发剪枝
- **THEN** 第 3 轮消息的相关性得分 MUST 显著高于无关轮次，并被优先保留在剪枝后的消息列表中，中文剪枝召回率 SHALL 大于 85%

#### Scenario: 数组型多模态与工具消息正确参与评分与 Token 估算
- **WHEN** 历史消息包含 `tool_use`、`tool_result`、图片或文档内容块（数组形态）
- **THEN** 评分与 Token 估算 MUST 提取其中的文本摘要、工具名称、错误标识及资产引用信息，不得将整条消息视为 `""` 或计为 0 token

#### Scenario: 中文 Token 估算避免低估超窗
- **WHEN** 剪枝器估算包含中文文本的消息 Token 数
- **THEN** 估算结果 SHALL 区分 CJK 字符与 ASCII 字符密度，避免使用统一的 `length / 4` 导致长中文会话严重超窗

### Requirement: Prefix-Cache-Safe Single Context Assembly
系统 SHALL 通过单一权威的上下文装配层构造每次模型调用的提示结构，消除多重重叠的动态上下文块堆叠，并 MUST 保证静态系统指令、工具定义与项目静态规范组成的前缀在多轮会话中保持字节级稳定。

#### Scenario: 多轮连续对话保持静态前缀稳定
- **WHEN** 用户在同一项目会话中连续发起多轮请求（无工具定义或静态规范变更）
- **THEN** 装配结果中静态前缀区域的哈希值 MUST 保持一致，动态工作记忆与检索证据 SHALL 置于静态前缀之后，长对话 Prefix Prompt Cache 命中率目标 SHALL 大于 70%

#### Scenario: 消除重复上下文块注入
- **WHEN** 历史对话、滚动记忆与任务状态包含相同约束或目标描述
- **THEN** 装配层 MUST 进行去重合并，每条约束或目标在单次请求中 SHALL 仅出现一次

#### Scenario: 被动注入证据受严格上限约束
- **WHEN** 系统在模型调用前执行默认被动上下文装配
- **THEN** 自动注入的检索证据区 MUST 不超过 1500 tokens（除非用户显式要求内联），其余细节 SHALL 通过主动检索工具按需获取

### Requirement: Five-Slot Context Budget Governance and Offloading
上下文预算治理器 SHALL 按五个固定槽位分配 Token 预算（静态系统与工具 ~15%、Working Memory ~10%、近期高保真对话 ~40%、历史工具结果与检索证据 ~20%、预留输出与推理空间 ~15%），并在超额时优先执行非破坏性外部化卸载。

#### Scenario: 大工具输出优先外部化卸载
- **WHEN** 历史工具结果超过 2KB（或单槽位预算上限）且不在当前最近活跃轮次内
- **THEN** 系统 MUST 将完整原始输出持久化至外部 Artifact Store，并在上下文中替换为包含不超过 3 行摘要与 `ref_id` 的占位指针，不得直接截断丢失全部信息

#### Scenario: 预算溢出时分级减载不丢失核心状态
- **WHEN** 会话总 Token 逼近上下文上限并触发减载
- **THEN** 系统 SHALL 按顺序执行：一级卸载大工具输出与历史二进制多模态载荷 → 二级压缩已卸载的冷对话为结构化 Episodic 摘要（保留所有 `ref_id` 与决策锚点）→ 全程 MUST 保持 Working Memory 硬约束区完整不被有损摘要覆盖

#### Scenario: 预算配置支持小窗口本地模型自适应
- **WHEN** 目标模型有效上下文窗口小于默认值（如 8K 或 32K 本地模型）
- **THEN** 五槽位预算 SHALL 按有效窗口等比缩放并保留最小可用输出缓冲，防止出现负阈值或每轮强制压缩
