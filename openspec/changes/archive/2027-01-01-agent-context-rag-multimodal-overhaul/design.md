# Design

## Context

参见 [proposal.md](proposal.md) 获取完整动机与问题清单。当前仓库的技术基线与约束如下：

- 运行时约束：Node.js `>=22.0.0`（安装态 CLI）、Bun（源码构建、测试与脚本）、TypeScript Strict + ESM 导入；**禁止新增 Python 代码或依赖**。
- 执行内核：`src/executionKernel/` 已具备 Zod 契约（`schemas.ts`）、Reducer、Policy、FileJournal、FinalizeGate 与 `off | shadow | canary | on` 灰度机制，但尚未承载 `WorkingMemorySnapshot` 与触发式 `IntentGate`。
- 检索现状：`src/services/contextRetrieval/` 已定义 `hybridRetrieval.ts` 与 `contextRetrievalPolicy.ts`（默认 `mixed` 含 `hybrid`），但 `src/appBridge/server.ts` 创建 `createDefaultContextRetrievalService` 时未传入 `searchHybrid`；`src/services/api/` 无统一 Embedding/Rerank 客户端；`src/utils/storage/SQLiteProvider.ts` 当前仅在 `typeof Bun !== 'undefined'` 时加载 `bun:sqlite`，Node.js 下直接 no-op。
- 剪枝与压缩：`src/utils/relevancePruning.ts`（`replace(/[^a-z]/g, '')`、`roughPruningTokenCount` 按 `length/4` 且数组型消息计 `0` token）与 `src/services/contextRetrieval/relevancePruningAdapter.ts`（`/[a-z0-9][a-z0-9_-]{2,}/g`）均忽略 CJK 且置空数组消息。
- 记忆与多模态：`src/services/SessionMemory/` 与 `src/services/autoDream/` 依赖 Anthropic GrowthBook 开关；`src/utils/knowledgeGraph.ts` 使用 Orama + 静态实体关系；`src/appBridge/protocol.ts` 的 `bridgeAttachmentSchema.kind` 仅支持 `["text", "image", "file"]`；`src/utils/pdf.ts` 受 20MB base64 直塞限制；`src/voice/voiceModeEnabled.ts` 强绑定 Anthropic OAuth。

## Goals / Non-Goals

**Goals:**

- 以 `src/executionKernel/` 为唯一权威编排微内核，在不引入 LangGraph 的前提下落地触发式意图门控、结构化 `WorkingMemorySnapshot` 与 Subagent 上下文隔离。
- 用“单一权威 Prefix-Cache-Safe `ContextAssembler` + 五槽位 `ContextBudgetManager`”替换 6 层堆叠拼接与有损剪枝。
- 构建基于本地单文件 SQLite 的 **Contextual Hybrid Retrieval + Agentic Search Tools（`doc_search`/`memory_search`）** 与 **Temporal Living Memory**。
- 构建统一全模态上下文织网（`MultimodalAssetEnvelope`、`asset_id`、双轨图片表征、Layout-Aware 文档解析 + Vision-First 页图读取、多 Provider `SpeechProvider`、`inspect_asset`）。
- 保证在纯文本本地模型（Ollama）、无 Embedding/Rerank、无视觉模型、旧版 Bridge 客户端及 Node.js/Bun 双运行时下均可平滑降级。

**Non-Goals:**

- 不引入 LangGraph 或通用静态 DAG 编排框架。
- 不引入外部重型向量数据库服务（Milvus / Qdrant / Pinecone / Postgres pgvector）。
- 不新增 Python 脚本、Python 包或 Python 运行时依赖。
- 不重写现有 Provider 传输层、权限体系或会话 Transcript 存储（通过窄适配器集成）。
- 不要求一次切换全部流量，禁止在单次执行中途切换 Legacy / Kernel 引擎。

## Architecture Overview

### 1. 编排微内核、意图门控与上下文装配总览

```mermaid
flowchart TB
  Input["用户输入 + 多模态附件 (Text / Image / Doc / Audio)"] --> Gate["IntentGate (src/executionKernel/intentGate.ts)"]
  Gate -->|简单直白低风险| Assembler["ContextAssembler + ContextBudgetManager"]
  Gate -->|指代/多模态/高风险| Frame["IntentFrame (归一化目标/约束/引用消解/歧义级别)"]
  Frame -->|ambiguity=high| Clarify["中断返回 1-2 个澄清问题"]
  Frame -->|ambiguity=none/low| Assembler

  subgraph Slots["五槽位 Prefix-Cache-Safe 装配"]
    S1["1. Static Prefix (~15%, 强缓存冻结)"]
    S2["2. WorkingMemorySnapshot (~10%, 无损结构化)"]
    S3["3. Recent High-Fidelity Turns (~40%)"]
    S4["4. Tool Summaries & Passive Evidence (~20%, <=1500 tokens)"]
    S5["5. Reserved Output Buffer (~15%)"]
  end

  Assembler --> Slots --> Kernel["AgentExecutionKernel (plan/act/observe/verify/repair/finalize)"]
  Kernel <--> Tools["工具层: doc_search / memory_search / inspect_asset / 现有工具"]
  Kernel <--> Sub["Subagent 上下文隔离 (仅回传带证据精炼摘要)"]
  Kernel --> Journal["FileJournal + WorkingMemorySnapshot 持久化"]
  Journal --> Bridge["App Bridge / SDK / Flutter 统一投影"]
```

### 2. 四层记忆体系与 Agentic Hybrid RAG 架构

```mermaid
flowchart LR
  subgraph L1["L1 Working Memory (常驻内核)"]
    WM["目标 / 硬约束 / 已否定方案 / assetLinks"]
  end

  subgraph L2["L2 Episodic Memory (会话轨迹)"]
    EP["Transcript + 压缩冷对话摘要 + ref_id"]
  end

  subgraph L3["L3 Temporal Semantic Memory"]
    TM["TemporalMemoryFact (validFrom/validTo/supersededBy)"]
    CR["冲突消解器 (ADD / UPDATE / INVALIDATE / NOOP)"]
  end

  subgraph L4["L4 Artifact & Document Store"]
    AS[".openclaude/assets/<sessionId>/"]
    DB["SQLite: doc_chunks + FTS5 + vectors + temporal_facts"]
  end

  Query["doc_search / memory_search"] --> Adapter["RetrievalModelAdapter (Embedding / Rerank / BM25 降级)"]
  Adapter --> RRF["BM25 (CJK) + Dense RRF 融合 → Rerank → Parent-Child 展开"]
  DB --> RRF
  TM --> RRF
  EP --> CR --> TM
  AS --> DB
```

### 3. 全模态统一上下文织网（Unified Multimodal Context Fabric）

```mermaid
flowchart LR
  subgraph Client["Flutter 工作台 / CLI"]
    T["Text"]
    I["Image"]
    D["PDF / Office / MD"]
    A["Audio / Recording"]
  end

  subgraph Envelope["统一资产信封"]
    AE["MultimodalAssetEnvelope (img_xx / doc_xx / aud_xx + SHA256)"]
    Store["Artifact Store 落盘"]
  end

  subgraph DualTrack["双轨表征流水线"]
    ImgCard["图片: OCR/UI/错误栈结构化卡片"]
    DocTree["文档: TOC + 页级摘要 + Markdown 表格 + 页图索引"]
    AsrSeg["语音: 术语表增强转写 + 毫秒时间戳分段"]
  end

  subgraph Runtime["按需精看与卸载"]
    Links["WorkingMemory.assetLinks 跨模态边"]
    Offload["超窗口自动卸载 base64 → 紧凑卡片"]
    Inspect["inspect_asset(asset_id, target, question)"]
  end

  Client --> AE --> Store
  Store --> ImgCard & DocTree & AsrSeg
  ImgCard & DocTree & AsrSeg --> Links --> Offload --> Inspect
```

## Decisions

### Decision 1: 保留并升格 `src/executionKernel/` 作为唯一编排内核（拒绝 LangGraph）
- **理由**：当前仓库已落地 `src/executionKernel/`（Reducer / Policy / FileJournal / FinalizeGate / Shadow & Canary）。通用 Coding/Knowledge Agent 的核心挑战是确定性生命周期、证据门控与崩溃恢复，而非硬编码静态路由图。将 `WorkingMemorySnapshot` 与 `IntentGate` 直接纳入内核，零框架膨胀、零双状态源。
- **替代方案**：引入 LangGraph.js 重构主循环 —— 被否决，因其静态图抽象限制强推理模型动态规划，且与现有 `executionKernel` 职责严重冲突。

### Decision 2: 触发式 `IntentGate` 而非每轮强制 LLM 改写
- **理由**：无条件每轮多调一次 LLM 会显著恶化简单指令的 TTFT 与成本。采用轻量启发式预分类器（检测指代词如“这个/刚才/上面/那张图/第N页”、附件存在性、主题跳变特征、高危操作关键词）决定是否触发快模型解析 `IntentFrame`。
- **替代方案**：每轮全量 LLM Intent Router —— 被否决，延迟与成本不可接受。

### Decision 3: Prefix-Cache-Safe 单一权威 `ContextAssembler` + 五槽位预算
- **理由**：将静态前缀（System Prompt + Tool Schemas + 静态项目规范）与动态内容（WorkingMemory、近期对话、工具摘要、被动证据）物理分区并严格按固定顺序组装，可消除 `composeStartPrompt()` 的 6 块重叠，最大化 Anthropic/OpenAI/Gemini Prefix Prompt Caching 命中率。
- **替代方案**：维持现有多段正则拼装并仅提高 `maxCharacters` —— 被否决，加剧 Lost-in-the-Middle 并持续破坏缓存。

### Decision 4: CJK 友好分词 + 结构化多模态文本投影
- **理由**：使用 Node/Bun 标准内置的 `Intl.Segmenter('zh', { granularity: 'word' })`（不可用时退化为 CJK bigram）叠加技术标识符正则（保留 `a-zA-Z0-9_./:-`），零第三方分词库依赖；同时为数组型消息提取 `text`、`tool_use.name/input摘要`、`tool_result.is_error/content摘要` 与 `asset_id` 卡片投影。Token 估算区分 CJK（~1.2 token/字符 或 `1 token / 0.8~1.5 char` 保守估计 `1 char ≈ 1 token`）与 ASCII（~`length / 4`）。
- **替代方案**：引入重量级 `tiktoken` / `jieba` WASM —— 被否决，增加包体积与跨平台打包风险。

### Decision 5: 本地 SQLite FTS5 + 向量索引（双运行时兼容）
- **理由**：MemexForge 是本地优先桌面/Web 工作台，SQLite 单文件天然支持事务、按项目隔离与毫秒级冷启动。检索算法采用 **BM25 + Dense Cosine RRF（Reciprocal Rank Fusion）+ 可选 Rerank**，万级切片内本地 Float32Array 余弦扫描结合 FTS5 预过滤即可稳定达到 P95 < 80ms，无需额外向量数据库进程。
- **运行时兼容策略**：封装统一的 `DatabaseDriver` 抽象（在 `src/utils/storage/SQLiteProvider.ts` 扩展）：
  1. Bun 环境：优先动态加载 `bun:sqlite`；
  2. Node.js `>=22.5` 环境：尝试动态加载 `node:sqlite`（`DatabaseSync`，按运行环境探测可用性）；
  3. 均不可用时：自动降级为内存索引 + 现有 JSON 文件持久化（`structured-context.json`），保持接口语义一致。
- **替代方案**：强制依赖外部 Qdrant/Chroma 或 Python `sentence-transformers` —— 被否决，违反项目约束并破坏桌面端安装体验。

### Decision 6: Temporal Living Memory 替换静态知识图谱
- **理由**：现有 `knowledgeGraph.ts` 将实体/关系扁平堆积在 Orama 中，无法表达“决策 B 推翻了决策 A”。新方案将每条事实建模为带 `validFrom`/`validTo`/`supersededBy` 的 `TemporalMemoryFact`，在写入时执行 `ADD`/`UPDATE`/`INVALIDATE`/`NOOP` 冲突消解；同时保留只读迁移/兼容门面，确保旧调用方平滑过渡。
- **替代方案**：在旧 `knowledgeGraph.ts` 上继续打补丁增加日期字段 —— 被否决，缺乏冲突消解语义与事务一致性。

### Decision 7: 统一 `MultimodalAssetEnvelope` + Vision-First 文档页级按需读取
- **理由**：将图片、文档（PDF/DOCX/PPTX/XLSX/MD）、音频全部纳入统一 `asset_id` 信封并落盘 Artifact Store，使历史轮次大载荷（base64 / 整包 PDF）可在 2 轮后安全卸载为语义卡片，既防爆窗又可通过 `inspect_asset` 毫秒级回看原始像素或页图。对于 PDF 优先走“TOC + 页级文本/表格 + 按需渲染页图”的 Vision-First 模式。
- **可选依赖策略**：文档解析器采用动态导入适配器（如 `pdfjs-dist` / `mammoth` / `xlsx` 等纯 JS/TS 库，待实施阶段核实包体积与许可后按需纳入），缺失时自动降级为内置提取或明确错误提示。

## Core Contracts & Data Schemas

### 1. `IntentFrame`（`src/executionKernel/intentGate.ts`）

```ts
export const intentReferenceSchema = z.object({
  mention: z.string().min(1),
  targetKind: z.enum(['asset', 'file', 'symbol', 'decision', 'turn']),
  targetId: z.string().min(1),
  confidence: z.number().min(0).max(1),
})

export const intentFrameSchema = z.object({
  triggered: z.boolean(),
  normalizedGoal: z.string().max(1_000),
  explicitConstraints: z.array(z.string().max(500)),
  resolvedReferences: z.array(intentReferenceSchema),
  ambiguityLevel: z.enum(['none', 'low', 'high']),
  clarificationQuestions: z.array(z.string().max(300)).max(2).optional(),
  triggerReasons: z.array(
    z.enum(['anaphora', 'multimodal', 'topic_shift', 'high_risk_write']),
  ),
})
```

### 2. `WorkingMemorySnapshot`（合入 `src/executionKernel/schemas.ts`）

```ts
export const assetLinkSchema = z.object({
  sourceId: z.string().min(1),   // 如 aud_03@00:12
  relation: z.enum(['refers_to', 'derived_from', 'maps_to', 'contradicts']),
  targetId: z.string().min(1),   // 如 img_01 或 doc_02#p4 或 src/foo.ts
  evidence: z.string().max(300).optional(),
  updatedAt: z.iso.datetime(),
})

export const workingMemorySnapshotSchema = z.object({
  schemaVersion: z.literal(1),
  activeObjective: z.string().max(1_000).nullable(),
  hardConstraints: z.array(z.string().max(500)),
  rejectedApproaches: z.array(z.string().max(500)),
  activeAssetIds: z.array(z.string().min(1)),
  assetLinks: z.array(assetLinkSchema),
  revision: z.number().int().nonnegative(),
  updatedAt: z.iso.datetime(),
})
```

### 3. `ContextBudgetAllocation`（`src/services/contextAssembly/contextBudgetManager.ts`）

```ts
export type ContextSlotName =
  | 'staticPrefix'
  | 'workingMemory'
  | 'recentTurns'
  | 'toolAndEvidence'
  | 'outputReserve'

export type ContextBudgetAllocation = {
  effectiveWindow: number
  slots: Record<ContextSlotName, number> // 默认比例 0.15 / 0.10 / 0.40 / 0.20 / 0.15
  passiveEvidenceCapTokens: number       // 默认 <= 1500
  toolOffloadThresholdBytes: number      // 默认 2048
}
```

### 4. `RetrievalModelAdapter`（`src/services/api/retrievalModels.ts`）

```ts
export type EmbeddingRequest = {
  inputs: Array<{ text?: string; imageBase64?: string; mimeType?: string }>
  purpose: 'document' | 'query'
  signal?: AbortSignal
}

export type RerankRequest = {
  query: string
  candidates: Array<{ id: string; text: string }>
  topK?: number
  signal?: AbortSignal
}

export interface RetrievalModelAdapter {
  readonly providerId: string
  readonly supportsMultimodalEmbedding: boolean
  embed(req: EmbeddingRequest): Promise<number[][]>
  rerank?(req: RerankRequest): Promise<Array<{ id: string; score: number }>>
}
```

支持实现：`openai_compatible`（`/v1/embeddings` + `/v1/rerank`）、`gemini`（`gemini-embedding-2`）、`fireworks`（`qwen3-embedding` / `qwen3-reranker`）、`ollama`（本地 `/api/embed`）、`none`（BM25 降级）。

### 5. `TemporalMemoryFact`（`src/services/memory/temporalMemory.ts`）

```ts
export type TemporalFactCategory =
  | 'preference'
  | 'architecture_decision'
  | 'constraint'
  | 'bug_lesson'
  | 'entity_link'

export type TemporalConflictDecision = 'ADD' | 'UPDATE' | 'INVALIDATE' | 'NOOP'

export type TemporalMemoryFact = {
  id: string
  category: TemporalFactCategory
  statement: string
  evidenceRefs: string[]
  validFrom: string
  validTo?: string
  supersededBy?: string
  confidence: number
  source: 'explicit_user' | 'session_extract' | 'auto_dream' | 'migrated_kg'
}
```

### 6. `MultimodalAssetEnvelope` 与 Bridge 协议增量扩展（`src/appBridge/protocol.ts`）

```ts
// bridgeAttachmentSchema.kind 扩展：向后兼容保留 'file'
kind: z.enum(['text', 'image', 'document', 'audio', 'file'])

// 新增可选信封元数据字段
assetId: z.string().min(1).optional(),
sha256: z.string().min(1).optional(),
durationMs: z.number().int().nonnegative().optional(),
pageCount: z.number().int().positive().optional(),

export type MultimodalAssetEnvelope = {
  assetId: string                // img_01 / doc_02 / aud_03
  sessionId: string
  turnId: string
  kind: 'image' | 'document' | 'audio'
  name: string
  mimeType: string
  sizeBytes: number
  sha256: string
  storagePath: string            // .openclaude/assets/<sessionId>/<assetId>.*
  summaryCard: Record<string, unknown>
  createdAt: string
}
```

### 7. Agentic Tools 契约（`src/tools/`）

- `doc_search({ query: string, doc_id?: string, expand_parent?: boolean, top_k?: number })` → 返回 `{ items: Array<{ id, docId, page?, headingPath, content, parentContent?, score, degraded }>, mode: 'hybrid' | 'bm25_fallback' }`
- `memory_search({ query: string, scope?: 'working' | 'session' | 'project' | 'all', categories?: TemporalFactCategory[], include_superseded?: boolean, time_range?: { from?: string; to?: string }, top_k?: number })` → 返回带 `evidenceRefs`、`validFrom`、`validTo`、`confidence` 的事实列表
- `inspect_asset({ asset_id: string, target?: { page?: number; region?: { x: number; y: number; w: number; h: number }; start_ms?: number; end_ms?: number }, question: string })` → 返回按需加载的精准观察结论、原始引用与可选临时图像内容块（不永久保留在历史消息中）

## Local SQLite Schema

在项目目录下 `knowledge.db`（或新建版本化表，兼容现有 `SQLiteProvider.ts`）新增以下表结构：

```sql
CREATE TABLE IF NOT EXISTS doc_chunks (
  id TEXT PRIMARY KEY,
  doc_id TEXT NOT NULL,
  parent_id TEXT,
  heading_path TEXT NOT NULL,
  page_num INTEGER,
  context_prefix TEXT NOT NULL,
  content TEXT NOT NULL,
  metadata_json TEXT,
  updated_at TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS doc_chunks_fts USING fts5(
  id UNINDEXED,
  heading_path,
  context_prefix,
  content,
  tokenize = 'unicode61'
);

CREATE TABLE IF NOT EXISTS chunk_embeddings (
  chunk_id TEXT PRIMARY KEY,
  model_id TEXT NOT NULL,
  dims INTEGER NOT NULL,
  vector_blob BLOB NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (chunk_id) REFERENCES doc_chunks(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS temporal_facts (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  statement TEXT NOT NULL,
  evidence_refs_json TEXT NOT NULL,
  valid_from TEXT NOT NULL,
  valid_to TEXT,
  superseded_by TEXT,
  confidence REAL NOT NULL,
  source TEXT NOT NULL,
  embedding_blob BLOB,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS multimodal_assets (
  asset_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  summary_card_json TEXT NOT NULL,
  toc_json TEXT,
  transcript_segments_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS asset_links (
  source_id TEXT NOT NULL,
  relation TEXT NOT NULL,
  target_id TEXT NOT NULL,
  evidence TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (source_id, relation, target_id)
);
```

## Codebase Mapping

| 阶段 | 文件/目录 | 变更类型 | 职责 |
| :--- | :--- | :--- | :--- |
| M1 | `src/utils/relevancePruning.ts` | 修改 | CJK 分词（`Intl.Segmenter`+bigram）、数组型多模态投影、分层 Token 估算 |
| M1 | `src/services/contextRetrieval/relevancePruningAdapter.ts` | 修改 | 与剪枝器复用统一分词与文本投影 |
| M1 | `src/services/contextAssembly/contextAssembler.ts` | 新增 | Prefix-Cache-Safe 单一权威上下文装配与去重 |
| M1 | `src/appBridge/server.ts` | 修改 | 替换 `composeStartPrompt()` 6 块堆叠，接入 `ContextAssembler` |
| M1 | `eval/suites/` | 新增 | 中文多轮指代、长上下文约束保持、混合检索与跨模态基准集 |
| M2 | `src/executionKernel/intentGate.ts` | 新增 | 触发式意图归一化、指代消解与歧义澄清 |
| M2 | `src/executionKernel/schemas.ts`、`types.ts`、`reducer.ts`、`fileJournal.ts` | 修改 | 合入 `WorkingMemorySnapshot` 与 `assetLinks` 持久化 |
| M2 | `src/services/contextAssembly/contextBudgetManager.ts` | 新增 | 五槽位预算治理与 >2KB 大输出/旧载荷外部化卸载 |
| M2 | `src/services/compact/autoCompact.ts`、`compactionPruning.ts` | 修改 | 对接 `ContextBudgetManager`，保护 `WorkingMemorySnapshot` |
| M2 | `src/tasks/` / Subagent 调用入口 | 修改 | 标准化带证据精炼回传契约 |
| M3 | `src/services/api/retrievalModels.ts` | 新增 | 统一 Embedding & Rerank 多 Provider 适配层 |
| M3 | `src/utils/storage/SQLiteProvider.ts` | 修改 | 双运行时驱动抽象 + FTS5/向量/时序/资产表 |
| M3 | `src/services/contextRetrieval/` | 修改 | Contextual Chunking、RRF + Rerank + Parent-Child、正式接线 `searchHybrid` |
| M3 | `src/services/memory/temporalMemory.ts` | 新增 | `TemporalMemoryFact` 存储与 `ADD/UPDATE/INVALIDATE/NOOP` 冲突消解 |
| M3 | `src/utils/knowledgeGraph.ts` | 迁移/兼容 | 提供旧数据导入至时序记忆门面，标记弃用静态写入路径 |
| M3 | `src/services/SessionMemory/`、`src/services/autoDream/` | 修改 | 剥离 GrowthBook 强依赖，改为本地配置驱动多 Provider 后台整合 |
| M3 | `src/tools/DocSearchTool/`、`src/tools/MemorySearchTool/`、`src/tools.ts` | 新增/修改 | 注册主动检索工具 |
| M4 | `src/appBridge/protocol.ts`、`src/appBridge/session.ts` | 修改 | 扩展 `document`/`audio` 协议、旧客户端兼容映射、资产信封管理 |
| M4 | `src/services/multimodal/assetStore.ts`、`imageCard.ts`、`documentParser.ts`、`speechProvider.ts` | 新增 | Artifact Store 落盘、双轨图片表征、PDF/Office 版面解析、术语增强多 Provider 语音管线 |
| M4 | `src/utils/pdf.ts`、`src/voice/voiceModeEnabled.ts` | 修改 | 对接新文档解析器与可插拔 `SpeechProvider`（解耦 OAuth 限制） |
| M4 | `src/tools/InspectAssetTool/` | 新增 | 注册 `inspect_asset` 按需回看工具 |
| M4 | `app/flutter_openclaude/` | 修改 | 支持录音/音频上传与 `[img_01]`/`[doc_02#p4]`/`[aud_03@00:15]` 资产引用卡片预览 |

## Risks / Trade-offs

- **[TTFT 延迟上升风险]** 新增 `IntentGate` 与 Rerank 可能增加 300~800ms 延迟 → 缓解：`IntentGate` 仅按特征触发（简单请求 0ms 旁路）；附件解析与向量化在上传阶段异步预计算；静态前缀冻结恢复 Prompt Cache，预计抵消并降低长对话 TTFT 40%~60%。
- **[多模态 Token 成本风险]** 图片双轨表征与文档页图解析增加入库消耗 → 缓解：对图片和文档启用 SHA256 内容去重缓存；历史 base64 超 2 轮自动卸载；仅对复杂图表页按需调用视觉模型。
- **[多 Provider 能力不齐风险]** 用户可能仅使用纯文本本地 Ollama → 缓解：严格分层降级表：无 Embedding → CJK BM25；无 Rerank → RRF 融合序；无主模型视觉 → 独立 `visionProvider` 或纯文本占位；无云端 ASR → 本地 ASR 或明确提示。
- **[跨运行时 SQLite 兼容风险]** Bun 与 Node.js 22 内置 SQLite API 存在差异 → 缓解：统一 `DatabaseDriver` 适配层，提供运行时特征探测 + 内存/JSON 降级路径，并在 `bun test` 与 Node 烟测中双重验证。
- **[大跨度迁移回归风险]** 同时改造剪枝、检索、内核与多模态可能引入回归 → 缓解：按 M1→M2→M3→M4 逐阶段交付；每阶段绑定 `eval/suites/` 门禁与 `executionKernel` 的 `off | shadow | canary | on` 灰度回滚开关。

## Migration Plan

1. **M1（止血与基线）**：上线 CJK/多模态剪枝修复与 `ContextAssembler`（提供开关可回退至旧 `composeStartPrompt`），固化评测基准基线。
2. **M2（编排内核与预算）**：合入 `IntentGate`、`WorkingMemorySnapshot` 与 `ContextBudgetManager`，先走 `shadow` 观测对比，再切 `canary` → `on`。
3. **M3（检索与记忆替换）**：初始化 SQLite 新表并执行旧 `knowledgeGraph` 只读迁移，开启 `hybrid` 真实接线与 `doc_search`/`memory_search`，逐步将被动注入上限收紧至 ≤ 1500 tokens。
4. **M4（全模态织网）**：增量扩展 Bridge 协议与 Flutter 端，旧客户端无感兼容；上线 `asset_id` 卸载与 `inspect_asset` 按需回看工具，达成 4 阶段全部量化指标后切换默认开启。
