# Proposal

## Why

当前 OpenClaude 运行时与 MemexForge（Flutter 桌面/Web 工作台）在长对话与多模态协作中持续出现**意图理解偏差**与**长上下文弱化/失忆**问题。代码审计确认，根因并非单一模型能力不足，而是底层存在剪枝中文与多模态失明、混合检索未接线空转、缺乏意图解析与指代消解门控、多头堆叠破坏 Prefix Prompt Cache、静态记忆无冲突消解、以及图/文档/语音模态割裂等系统性缺陷。趁 `src/executionKernel/` 确定性执行内核已具备契约与灰度基础设施，需要以规范先行的方式一次性确立 M1~M4 全量生产级架构改造蓝图，彻底替换过时的被动 RAG 与启发式拼接机制。

## What Changes

本次变更覆盖 M1~M4 全量四个研发阶段，坚持 **“确定性微内核（`src/executionKernel/`）+ 模型驱动内环 + 主动式混合检索 + 全模态统一资产织网”** 的前沿架构路线（**不引入 LangGraph**，不新增 Python 依赖，不强依赖外部向量数据库服务）：

- **M1 — 止血修复与评测基建**：
  - 修复 `src/utils/relevancePruning.ts`（`word.replace(/[^a-z]/g, '')`、`roughPruningTokenCount` 按 `length/4` 估算且数组消息计 0 token）与 `src/services/contextRetrieval/relevancePruningAdapter.ts`（`/[a-z0-9][a-z0-9_-]{2,}/g`）的 CJK 中文分词盲区及数组型多模态消息置空缺陷。
  - 重构 `src/appBridge/server.ts` 的 `composeStartPrompt()`，消除 `<active-project>`、`<retrieved-context>`、`<rolling-task-memory>`、`<current-task-state>`、`<conversation-anchors>`、`<transcript-context>` 六层半重复动态堆叠，替换为单一权威、静态前缀冻结的 `ContextAssembler`。
  - 建立 `eval/suites/` 自动化专项评测集（中文多轮指代、长上下文约束保持、混合检索召回、跨模态关联问答），量化 M1~M4 每阶段验收指标。
- **M2 — 前沿编排深化、意图门控与预算治理**：
  - 保留并升格 `src/executionKernel/` 为全局编排微内核，复用其 Shadow/Canary 灰度与回滚机制。
  - 新增触发式 `IntentGate`（`src/executionKernel/intentGate.ts`），仅在存在指代词、多模态附件、跨主题切换或高破坏性写操作时执行意图归一化、指代消解与低成本歧义澄清，简单指令旁路零额外延迟。
  - 将 `WorkingMemorySnapshot`（活跃目标、不可丢失硬约束、已否定方案、活跃资产引用表）纳入 `src/executionKernel/schemas.ts` 与 `FileJournal` 持久化，彻底解耦“不可丢失结构化状态”与“可压缩对话流水”。
  - 新增 5 槽位 `ContextBudgetManager`（静态系统 ~15%、Working Memory ~10%、近期对话 ~40%、历史工具与检索 ~20%、预留输出 ~15%），对 >2KB 大工具输出和历史多模态 base64 执行一级外部化卸载。
  - 强化 Subagent 探索任务上下文隔离，主线程仅接收带证据引用的精炼摘要。
- **M3 — 前沿 RAG 与时序活记忆**：
  - 新增统一 `RetrievalModelAdapter`（`src/services/api/retrievalModels.ts`），支持 OpenAI 兼容 `/v1/embeddings` + `/v1/rerank`、Gemini `gemini-embedding-2`、Fireworks `qwen3-embedding/reranker` 与 Ollama 本地模型，无配置时平滑降级为 CJK 友好 BM25。
  - 升级本地存储底座（扩展 `src/utils/storage/SQLiteProvider.ts`），支持 SQLite FTS5 全文索引与本地向量检索（兼容 Bun `bun:sqlite` 与 Node.js `>=22` 安全降级路径），单次本地混合检索 P95 < 80ms。
  - 实装 Contextual Chunking + BM25/Dense RRF 融合 + Rerank 精排 + Parent-Child 父章节回溯流水线，并在 `src/appBridge/server.ts` 正式接线；新增主动式 Agentic Search 工具 `doc_search` 与 `memory_search`，将每轮被动预注入收敛至 ≤ 1500 tokens。
  - 新增 `TemporalMemoryFact` 模型与写入冲突消解（`ADD` / `UPDATE` / `INVALIDATE` / `NOOP`），替代 `src/utils/knowledgeGraph.ts` 静态无时效实体堆积；剥离 `src/services/SessionMemory/` 与 `src/services/autoDream/` 对 Anthropic 内部 GrowthBook 开关的强绑定，改造成本地配置驱动、多 Provider 兼容的后台记忆整合引擎。
- **M4 — 全模态统一上下文织网**：
  - **BREAKING（协议增量扩展，保持向后兼容可选字段）**：扩展 `src/appBridge/protocol.ts` 中 `bridgeAttachmentSchema.kind` 支持 `["text", "image", "document", "audio"]`，引入 `MultimodalAssetEnvelope` 与稳定短 `asset_id`（如 `img_01`、`doc_02`、`aud_03`），同步更新 Flutter 工作台 `app/flutter_openclaude/` 支持录音/音频上传与资产引用卡片 UI。
  - 落地图片双轨表征（原图落盘 Artifact Store + OCR/UI/错误栈结构化语义卡片 + 超过 2 轮自动卸载 base64）。
  - 替代 `src/utils/pdf.ts` 整包 base64 与 `structuredDocumentIndexer.ts` 仅支持 Markdown `#` 的局限，构建 Layout-Aware 文档解析器（PDF/DOCX/PPTX/XLSX/MD），输出 TOC 目录树、页级摘要、表格 Markdown 与 Vision-First 页图索引，支持 20MB+ 长 PDF 零爆窗。
  - 抽象可插拔 `SpeechProvider`（解耦 `src/voice/voiceModeEnabled.ts` 对 Anthropic OAuth `voice_stream` 的强绑定），支持原生多模态音频、云端 Whisper/兼容 ASR 与本地 ASR，结合项目术语表进行 Domain-Aware 纠错并输出带毫秒时间戳的分段文本。
  - 在 `WorkingMemory.assetLinks` 维护跨模态锚点关联，并提供原生 `inspect_asset(asset_id, target, question)` 工具支持按需精看历史图片区域、文档页图与音频片段。

## Capabilities

### New Capabilities

- `context-assembly-and-budget`: CJK 与多模态消息感知的相关性评分与剪枝、Prefix-Cache-Safe 单一权威上下文装配器、5 槽位硬预算治理与大载荷外部化卸载。
- `intent-gate-and-kernel-memory`: 触发式意图归一化与指代消解门控、`ExecutionKernel` 内嵌 `WorkingMemorySnapshot` 权威状态持久化、以及 Subagent 上下文隔离回传机制。
- `agentic-hybrid-rag`: 多 Provider 统一 Embedding/Rerank 适配层、SQLite FTS5 + 本地向量存储底座、Contextual Hybrid Retrieval（BM25 + Dense + Rerank + 父子块）与 `doc_search` / `memory_search` 主动检索工具。
- `temporal-living-memory`: 带有效时间区间与来源证据的 `TemporalMemoryFact` 模型、写入冲突消解（`ADD`/`UPDATE`/`INVALIDATE`/`NOOP`）、以及解耦 GrowthBook 的本地多 Provider 后台记忆整合引擎。
- `multimodal-context-fabric`: 统一 `MultimodalAssetEnvelope` 与 Bridge/Flutter 多模态协议、图片双轨表征、PDF/Office 版面与页级按需读取、术语增强多 Provider `SpeechProvider`、跨模态引用表与 `inspect_asset` 按需回看工具。

### Modified Capabilities

无（当前仓库尚未建立 `openspec/specs/` 主规范基线，上述 5 个能力域均作为首批增量规范创建）。

## Impact

- **运行时与内核**：`src/executionKernel/`（`schemas.ts`、`types.ts`、`reducer.ts`、`fileJournal.ts`、新增 `intentGate.ts`）、`src/query.ts`、`src/QueryEngine.ts`、`src/tools.ts`。
- **上下文装配与压缩**：`src/utils/relevancePruning.ts`、`src/services/contextRetrieval/relevancePruningAdapter.ts`、`src/services/compact/autoCompact.ts`、`src/services/compact/compactionPruning.ts`、新增 `contextAssembler.ts` 与 `contextBudgetManager.ts`。
- **检索、存储与记忆**：`src/services/api/retrievalModels.ts`（新增）、`src/services/contextRetrieval/`、`src/utils/storage/SQLiteProvider.ts`、`src/utils/knowledgeGraph.ts`（逐步废弃并由时序记忆适配层兼容替换）、`src/services/SessionMemory/`、`src/services/autoDream/`。
- **多模态与跨端协议**：`src/appBridge/protocol.ts`、`src/appBridge/server.ts`、`src/appBridge/session.ts`、`src/utils/pdf.ts`、`src/voice/voiceModeEnabled.ts`、新增 `src/services/multimodal/` 与 `src/tools/` 下 `doc_search` / `memory_search` / `inspect_asset` 工具、`app/flutter_openclaude/`。
- **评测与验证**：`eval/suites/`（新增）、`package.json`（按需引入纯 TS/JS 文档解析可选依赖，不引入 Python 依赖，不改动 Bun/Node 22 工具链）。
- **兼容性与风险控制**：通过 `src/executionKernel/` 现有 `off | shadow | canary | on` 灰度模式与功能开关分阶段切流，确保旧协议客户端（仅传 `text`/`image`/`file`）、无 Embedding/无视觉/离线本地 Ollama 环境均可安全降级运行。
