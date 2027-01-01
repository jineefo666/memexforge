# agentic-hybrid-rag Specification

## Purpose

构建多 Provider 自适应的混合向量与精排能力、基于本地单文件 SQLite 的高效检索底座，以及“语境增强混合检索 + 主动式 Agentic Search 工具”双模召回体系，彻底替换空转且纯被动注入的传统 RAG 机制。

## Requirements

### Requirement: Unified Embedding and Rerank Provider Adapter
系统 SHALL 提供统一的检索模型适配层，兼容多种云端与本地 Embedding 及 Rerank 服务，并在无向量模型配置时平滑降级为 CJK 友好 BM25 检索。

#### Scenario: 多 Provider 统一配置与调用
- **WHEN** 用户配置 OpenAI 兼容 `/v1/embeddings` + `/v1/rerank`、Gemini `gemini-embedding-2`、Fireworks `qwen3-embedding/reranker` 或本地 Ollama 向量模型
- **THEN** 检索适配层 MUST 通过统一接口完成文本（及支持时的多模态）向量化与候选重排，返回归一化分值

#### Scenario: 无向量模型或服务不可达时自动降级
- **WHEN** 环境未配置 Embedding/Rerank 服务，或远端服务超时/返回错误
- **THEN** 混合检索 MUST 自动降级为中英文分词 BM25 词法检索并返回有效候选与降级标识，不得静默返回空结果或中断会话

### Requirement: Local SQLite Hybrid Storage Engine
系统 SHALL 提供基于本地单文件 SQLite 的统一持久化检索存储（支持按项目目录隔离、FTS5 全文索引与本地向量索引），在 Bun 与 Node.js `>=22` 运行时下均保持可用且无重型外部数据库依赖。

#### Scenario: 单次本地混合检索满足低延迟指标
- **WHEN** 在项目知识库（万级以内切片）执行一次 BM25 + 向量融合检索
- **THEN** 本地存储检索阶段 P95 延迟 SHALL 小于 80ms，且无需启动任何外部数据库进程

#### Scenario: 跨运行时安全降级
- **WHEN** 运行时缺少原生 `bun:sqlite`（例如 Node.js CLI 运行模式）
- **THEN** 存储层 SHALL 按兼容顺序切换至 Node 可用 SQLite 实现或内存/JSON 降级路径，保证构建与运行均不崩溃

### Requirement: Contextual Hybrid Retrieval with Parent-Child Expansion
文档与知识入库检索 SHALL 采用 Contextual Chunking（注入文档标题、章节路径与一句话语境摘要）、BM25 + 稠密向量 RRF 融合、可选 Rerank 精排及 Parent-Child 父章节回溯，避免固定切块导致的断章取义。

#### Scenario: 命中子切片自动展开父章节上下文
- **WHEN** 检索命中某文档深层子切片且调用方启用父章节展开
- **THEN** 返回结果 MUST 包含该子切片所属父章节的完整上下文（受单条字符上限保护）及来源路径/页码锚点，长文档与跨会话基准集 MRR@5 SHALL 达到或超过 0.85

#### Scenario: 同义改写与中英文混合查询稳定召回
- **WHEN** 用户使用与原文表述不同的同义中文或中英文混合查询历史决策/文档
- **THEN** 融合检索 SHALL 同时利用稠密向量语义相似度与词法精确匹配将相关条目排入 Top-5

### Requirement: Agentic Search Tools Replacing Passive Full Injection
系统 MUST 向模型暴露主动式检索工具（`doc_search` 与 `memory_search`）并在 App Bridge 与 CLI 主链路正式接线混合检索，取代每轮请求前无差别预注入 6000 字符的被动模式。

#### Scenario: 主链路调用真实混合检索而非空转占位
- **WHEN** App Bridge 或 CLI 在 `mixed` 模式下处理检索请求
- **THEN** 检索服务 MUST 实际执行已接线的混合检索链路，不得忽略 `hybrid` 源

#### Scenario: 模型按需调用 `doc_search` 与 `memory_search` 逐层下钻
- **WHEN** 模型需要查阅历史会话决策、项目规范或长文档具体章节
- **THEN** 模型 SHALL 可调用 `memory_search`（支持 `scope` 与时间范围过滤）或 `doc_search`（支持 `doc_id` 与 `expand_parent`），返回带置信度、来源证据及截断摘要的结构化结果

#### Scenario: 检索结果具备来源与置信度元数据
- **WHEN** `doc_search` 或 `memory_search` 返回匹配项
- **THEN** 每条结果 MUST 携带 `id`、`source`、`score`、`evidenceRef`、`updatedAt` 及是否处于降级模式标识
