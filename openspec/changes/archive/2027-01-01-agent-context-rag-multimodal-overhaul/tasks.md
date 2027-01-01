# Tasks

## 1. M1: CJK/多模态剪枝止血、Prefix-Cache 上下文装配与评测基建

- [x] 1.1 在 `src/utils/relevancePruning.ts` 实现 CJK 友好分词（`Intl.Segmenter('zh')` + bigram 降级 + 保留技术标识符）、数组型多模态/工具消息结构化文本投影及区分 CJK/ASCII 密度的 Token 估算，并同步更新 `src/services/contextRetrieval/relevancePruningAdapter.ts` 复用同一分词与投影函数；运行 `bun test ./src/services/contextRetrieval/relevancePruningAdapter.test.ts` 与新增单测验证中文剪枝召回率 > 85% 且数组消息 token 不再为 0。
- [x] 1.2 新增 `src/services/contextAssembly/contextAssembler.ts`，实现静态前缀冻结（System/Tool/静态项目规范）、动态槽位（Working Memory、近期对话、被动证据 ≤ 1500 tokens）分区组装与约束去重；运行新增单元测试验证连续多轮静态前缀哈希完全一致。
- [x] 1.3 修改 `src/appBridge/server.ts` 的 `composeStartPrompt()` 接入 `ContextAssembler`（保留功能开关回退旧行为），消除 6 层半重复动态堆叠；运行 `bun test ./src/appBridge/server.test.ts ./src/appBridge/serverTranscriptBudget.test.ts` 验证通过。
- [x] 1.4 在 `eval/suites/` 新增专项回归用例集（中文多轮指代、长上下文约束保持、混合检索、跨模态问答共 ≥ 30 条）及评测脚本入口，运行 `bun run eval:agent`（或对应新脚本）记录 M1 优化前后基线报告。

## 2. M2: 编排微内核深化、意图门控与预算治理

- [x] 2.1 新增 `src/executionKernel/intentGate.ts`，实现轻量启发式触发器（仅在指代词、多模态附件、跨主题切换、高危写操作时调用）及结构化 `IntentFrame`（`normalizedGoal`、`explicitConstraints`、`resolvedReferences`、`ambiguityLevel`、`clarificationQuestions`）解析与超时安全降级；运行新增单元测试验证直白指令 0 次模型调用、高歧义返回 1~2 个澄清问题。
- [x] 2.2 扩展 `src/executionKernel/schemas.ts`、`types.ts`、`reducer.ts` 与 `fileJournal.ts`，合入 `WorkingMemorySnapshot`（含 `activeObjective`、`hardConstraints`、`rejectedApproaches`、`activeAssetIds`、`assetLinks`）；运行 `bun test ./src/executionKernel/reducer.test.ts ./src/executionKernel/journal.test.ts ./src/executionKernel/recovery.test.ts` 验证崩溃恢复后工作记忆完整一致。
- [x] 2.3 新增 `src/services/contextAssembly/contextBudgetManager.ts`，实现五槽位比例预算（15%/10%/40%/20%/15%，适配小窗口模型等比缩放）及 >2KB 历史工具结果外部化卸载为 `ref_id` + ≤3 行摘要；运行单元测试验证大输出卸载与小窗口（8K/32K）无负阈值。
- [x] 2.4 改造 `src/services/compact/autoCompact.ts` 与 `src/services/compact/compactionPruning.ts` 对接 `ContextBudgetManager` 与 `WorkingMemorySnapshot`，确保压缩仅作用于已卸载的冷对话流水而不覆盖硬约束；运行 `bun test ./src/services/compact/autoCompact.test.ts ./src/services/compact/compactionPruning.test.ts` 验证 50 轮模拟压缩后约束保持率 ≥ 95%。
- [x] 2.5 规范 Subagent 探索任务回传契约（隔离中间检索日志，仅返回带证据引用的精炼结论及失败时部分覆盖说明），在相关 `src/tasks/` 或子代理测试中验证回传结构及主线程记忆未被污染。
- [x] 2.6 通过 `src/executionKernel/` 现有 `shadow` / `canary` 开关完成集成测试（`bun test ./src/query/executionKernel.integration.test.ts`），验证 `shadow` 模式无额外副作用且回滚仅影响新建执行。

## 3. M3: 前沿 RAG 替换与时序活记忆

- [x] 3.1 新增 `src/services/api/retrievalModels.ts` 实现统一 `RetrievalModelAdapter`，支持 OpenAI 兼容 `/v1/embeddings` + `/v1/rerank`、Gemini `gemini-embedding-2`、Fireworks `qwen3-embedding/reranker`、Ollama `/api/embed` 及无配置 BM25 降级；运行新增 mock 单元测试验证多 Provider 归一化与超时自动降级。
- [x] 3.2 扩展 `src/utils/storage/SQLiteProvider.ts` 实现双运行时 `DatabaseDriver` 抽象（Bun `bun:sqlite` → Node 22 `node:sqlite` 探测 → JSON/内存降级），并创建 `doc_chunks`、`doc_chunks_fts`（FTS5）、`chunk_embeddings`、`temporal_facts`、`multimodal_assets`、`asset_links` 表；运行 `bun test ./src/utils/storage/SQLiteProvider.test.ts` 及 Node 冒烟检查验证跨运行时可用。
- [x] 3.3 升级 `src/services/contextRetrieval/` 实现 Contextual Chunking（注入标题/章节路径/语境前缀）、BM25 + Dense RRF 融合、可选 Rerank 精排与 Parent-Child 父章节展开，并在 `src/appBridge/server.ts` 正式接线 `searchHybrid`；运行 `bun test ./src/services/contextRetrieval/hybridRetrieval.test.ts ./src/services/contextRetrieval/contextRetrievalService.test.ts` 与基准测试验证 MRR@5 ≥ 0.85 且本地检索 P95 < 80ms。
- [x] 3.4 新增 `src/services/memory/temporalMemory.ts` 实现 `TemporalMemoryFact` 存储与写入冲突消解（`ADD` / `UPDATE` / `INVALIDATE` / `NOOP`），默认过滤已失效事实并保护高置信度显式约束；运行单元测试验证旧决策覆盖准确率 ≥ 95% 且重复表述判定为 `NOOP`。
- [x] 3.5 为 `src/utils/knowledgeGraph.ts` 提供旧数据到 `TemporalMemoryFact` 的只读迁移导入函数与兼容读取门面，并解耦 `src/services/SessionMemory/` 与 `src/services/autoDream/` 对 Anthropic 内部 GrowthBook 开关的强绑定，改为本地配置驱动与多 Provider 兼容；运行新增与既有记忆测试验证非 Anthropic Provider 下后台整合正常触发。
- [x] 3.6 新增 `src/tools/DocSearchTool/` 与 `src/tools/MemorySearchTool/` 并在 `src/tools.ts` 注册主动检索工具，将被动上下文预注入上限收敛至 ≤ 1500 tokens；运行工具调用测试验证参数校验、来源证据返回与降级标识。

## 4. M4: 全模态统一上下文织网与跨端集成

- [x] 4.1 扩展 `src/appBridge/protocol.ts`（`bridgeAttachmentSchema.kind` 支持 `document`/`audio`，新增可选 `assetId`/`sha256`/`durationMs`/`pageCount`，保持旧 `file` 自动映射兼容），并新增 `src/services/multimodal/assetStore.ts` 实现 SHA256 去重落盘与短 `asset_id` 分配；运行 `bun test ./src/appBridge/protocol.test.ts` 及新增存储单测验证新旧协议兼容。
- [x] 4.2 新增 `src/services/multimodal/imageCard.ts` 并改造 `src/appBridge/session.ts`，实现图片双轨表征（原图落盘 + 结构化 OCR/UI/报错栈语义卡片，非视觉主模型自动路由至 `visionProvider`）及超过 2 轮自动卸载 base64 为 ≤ 200 tokens 卡片；运行 `bun test ./src/appBridge/session.test.ts` 验证 10+ 张截图混排不爆窗。
- [x] 4.3 新增 `src/services/multimodal/documentParser.ts` 并重构 `src/utils/pdf.ts` 与 `src/services/contextRetrieval/structuredDocumentIndexer.ts`，实现 PDF/DOCX/PPTX/XLSX/MD 的 Layout-Aware 解析（TOC、页级摘要、Markdown 表格、页码锚点 `doc_xx#pN`、Vision-First 页图索引及缺失可选依赖优雅降级）；运行单元测试验证 20MB+ 大 PDF 不会整包 base64 塞入主上下文。
- [x] 4.4 新增 `src/services/multimodal/speechProvider.ts` 并解耦 `src/voice/voiceModeEnabled.ts` 对 Anthropic OAuth 的强绑定，支持原生多模态音频、云端 Whisper/兼容 ASR 与本地 ASR，结合项目术语表注入实现带毫秒时间戳分段转写（`aud_xx@mm:ss`）；运行单元测试验证术语表注入与多 Provider 路由。
- [x] 4.5 新增 `src/tools/InspectAssetTool/` 并在 `src/tools.ts` 注册 `inspect_asset(asset_id, target, question)` 工具，打通 `WorkingMemory.assetLinks` 跨模态关联边；运行跨模态指代端到端测试验证按需读取原图区域/文档页图/音频片段且跨模态准确率 ≥ 88%。
- [x] 4.6 更新 Flutter 工作台 `app/flutter_openclaude/` 的桥接协议模型与 UI 组件，支持录音/音频上传以及 `[img_01]`、`[doc_02#p4]`、`[aud_03@00:15]` 资产引用卡片展示与点击预览；执行对应 Flutter 测试/分析验证无编译错误。

## 5. 全量回归与文档同步

- [x] 5.1 运行核心校验命令：`bun run typecheck && bun run typecheck:type-tests && bun run smoke && bun run test:provider`，并修复全部类型或回归问题。
- [x] 5.2 运行 `eval/suites/` 完整评测集，确认中文剪枝召回率 > 85%、Prompt Cache 命中率 > 70%、约束遗忘率 < 5%、检索 MRR@5 ≥ 0.85、旧决策覆盖准确率 ≥ 95%、跨模态指代准确率 ≥ 88%。
- [x] 5.3 同步更新受影响的用户/架构文档（如 `docs/agent-workbench.md` 与 `docs/integrations/`）并运行 `openspec validate --change "agent-context-rag-multimodal-overhaul"` 确认规范与实现一致。
