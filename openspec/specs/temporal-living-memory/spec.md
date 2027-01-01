# temporal-living-memory Specification

## Purpose

以带有效时间区间、来源证据与写入冲突消解能力的时序活记忆（Temporal Living Memory）替换扁平静态知识图谱，并解耦后台记忆提炼与整合引擎对特定供应商内部开关的强绑定，防止过时决策误导当前任务。

## Requirements

### Requirement: Temporal Living Memory Fact Model
系统 SHALL 使用结构化 `TemporalMemoryFact` 记录语义记忆（分类覆盖 `preference`、`architecture_decision`、`constraint`、`bug_lesson`、`entity_link`），每条事实 MUST 包含来源证据引用（`evidenceRefs`）、生效时间（`validFrom`）、可选失效时间（`validTo`）、替代引用（`supersededBy`）与置信度。

#### Scenario: 历史事实可追溯来源证据
- **WHEN** 记忆系统保存一条架构决策或用户偏好
- **THEN** 该事实 MUST 记录产生该结论的消息 ID、文件路径或 `asset_id` 作为 `evidenceRefs`，并支持查询时回溯

#### Scenario: 默认检索过滤已失效历史事实
- **WHEN** 常规任务调用 `memory_search` 且未显式请求历史版本
- **THEN** 返回结果 MUST 排除已设置 `validTo` 或 `supersededBy` 的失效事实；当用户显式询问决策演变历史时 SHALL 允许包含失效链

### Requirement: Write-Time Conflict Resolution
记忆写入管道在持久化新提取事实时，SHALL 先检索相似现有事实并执行冲突消解判定（`ADD` / `UPDATE` / `INVALIDATE` / `NOOP`），以非破坏性方式更新时序链。

#### Scenario: 新决策推翻旧决策时自动标记失效
- **WHEN** 用户明确提出“不再使用方案 A，改用方案 B”
- **THEN** 冲突消解器 MUST 将方案 A 对应事实标记 `validTo` 与 `supersededBy`，同时写入方案 B 为当前有效事实，旧决策覆盖准确率 SHALL 达到或超过 95%

#### Scenario: 重复表述不产生冗余事实
- **WHEN** 新提取事实与现有有效事实语义等价且无新增信息
- **THEN** 冲突消解器 MUST 判定为 `NOOP` 或仅刷新确认时间与置信度，避免记忆库膨胀

#### Scenario: 低置信度推断不得覆盖高置信度显式约束
- **WHEN** 后台自动推断出的偏好与用户显式确认的硬约束冲突
- **THEN** 系统 MUST 保留高置信度显式约束并忽略或降级该低置信度推断

### Requirement: Provider-Agnostic Background Memory Consolidation
后台会话记忆提炼与跨会话整合引擎 SHALL 剥离对 Anthropic 内部 GrowthBook 开关的强依赖，改为通过本地项目/全局配置驱动，并兼容所有已配置的云端及本地模型 Provider。

#### Scenario: 非 Anthropic Provider 下正常启用后台记忆整合
- **WHEN** 用户仅配置 OpenAI 兼容 API、Gemini 或本地 Ollama，并在本地配置中启用记忆整合
- **THEN** 后台记忆提炼与整合任务 MUST 正常按阈值触发并写入时序记忆存储，不得因缺少 GrowthBook 或 Anthropic OAuth 被静默禁用

#### Scenario: 兼容迁移历史静态知识图谱数据
- **WHEN** 项目目录存在旧版静态知识图谱数据且未手动禁用兼容
- **THEN** 系统 SHALL 提供只读迁移/导入路径将有效规则与摘要转换为 `TemporalMemoryFact`，且保留兼容读取门面避免破坏旧调用方
