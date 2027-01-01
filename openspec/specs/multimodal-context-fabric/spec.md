# multimodal-context-fabric Specification

## Purpose

建立覆盖文字、图片、文档（PDF/Office/Markdown）与语音的统一多模态上下文织网（Unified Multimodal Context Fabric），让多模态附件从一次性临时字节流升级为具备持久化短 ID、双轨表征、跨模态引用锚点与按需回看能力的第一等公民。

## Requirements

### Requirement: Unified Multimodal Asset Envelope and Extended Protocol
App Bridge 与运行时协议 SHALL 扩展支持 `text`、`image`、`document` 与 `audio` 四类模态，并为每个进入会话的多模态资产分配全局稳定短 ID（如 `img_01`、`doc_02`、`aud_03`），落盘至项目级 Artifact Store。

#### Scenario: 上传多模态附件生成持久化信封
- **WHEN** 客户端通过 App Bridge 或 CLI 提交图片、文档或音频附件
- **THEN** 系统 MUST 计算 SHA256 去重校验、将原始字节落盘至会话 Artifact 目录、分配稳定短 `asset_id` 并记录 `turnId`、MIME 类型、大小与时间戳

#### Scenario: 向下兼容仅发送旧字段的客户端
- **WHEN** 旧版本客户端仅发送 `kind: "text" | "image" | "file"` 且未携带新扩展字段
- **THEN** 协议解析器 MUST 正常接收并将 `file` 按扩展名/MIME 自动映射为 `document`、`audio` 或通用文件信封，不得中断现有客户端连接

#### Scenario: Flutter 工作台展示资产引用卡片并支持音频上传
- **WHEN** 用户在 Flutter 工作台录音/上传音频、文档或图片并在后续对话中被引用
- **THEN** 工作台 UI SHALL 展示对应资产卡片（包含 `asset_id`、类型与简要状态），点击引用标记（如 `[img_01]`、`[doc_02#p4]`、`[aud_03@00:15]`）可定位预览对应内容

### Requirement: Dual-Track Image Representation and Automatic Offloading
图片附件 SHALL 采用“原图持久化 + 结构化视觉语义卡片”双轨表征；历史轮次中的图片原始 base64 载荷超过保留窗口后 MUST 自动卸载为紧凑语义卡片。

#### Scenario: 图片入库生成结构化语义卡片
- **WHEN** 图片进入会话
- **THEN** 系统 SHALL 异步生成结构化语义卡片（包含 `caption`、`ocrText`、`uiElements`、`errorCodes`、`entities`），而非无结构散文；若主模型不支持视觉，则自动路由至配置的视觉模型生成卡片

#### Scenario: 历史图片自动卸载防止多图爆窗
- **WHEN** 某图片已超出最近 2 轮活跃窗口且会话包含 10 张以上截图
- **THEN** 消息历史中的原始 base64 数据 MUST 被替换为不超过 200 tokens 的语义卡片与 `asset_id`，原图仍保留在 Artifact Store 供随时回看

### Requirement: Layout-Aware Document Ingestion and Vision-First Page Access
文档（PDF、DOCX、PPTX、XLSX、Markdown）SHALL 告别整包 PDF base64 直塞与仅支持 Markdown 标题的局限，采用版面感知解析输出目录树（TOC）、页级摘要、Markdown 表格与按需页图索引。

#### Scenario: 大体积 PDF 零爆窗入库与按需读取
- **WHEN** 用户上传大于 20MB 或数十页的 PDF 文档
- **THEN** 系统 MUST 解析生成文档 TOC、页级摘要、结构化文本切片（携带页码锚点 `doc_xx#pN`）及复杂页面渲染图索引，不得直接将整份 PDF base64 注入主上下文窗口

#### Scenario: Office 与表格文档保留结构化信息
- **WHEN** 用户上传 DOCX、PPTX 或 XLSX 文档
- **THEN** 解析器 SHALL 保留标题层级、工作表名称/表头关系与 Markdown 表格，避免退化为扁平纯文本

#### Scenario: 无可选文档依赖时优雅降级
- **WHEN** 运行环境中未安装某些可选版面解析依赖或文档为加密/损坏文件
- **THEN** 系统 MUST 返回明确的结构化错误或降级为可用纯文本提取路径，不得导致整个会话不可恢复

### Requirement: Provider-Agnostic Speech Pipeline with Domain Hotwords
语音输入与转写 SHALL 解耦对 Anthropic OAuth `voice_stream` 的强绑定，通过可插拔 `SpeechProvider` 支持原生多模态音频直通、云端 Whisper/兼容 ASR API 与本地 ASR，并注入项目术语表提升技术词准确率。

#### Scenario: 多 Provider 语音转写输出带时间戳分段
- **WHEN** 用户通过非 Anthropic Provider 或本地模式提交音频片段
- **THEN** 系统 SHALL 使用已配置的 `SpeechProvider` 生成带毫秒时间戳与可选说话人标记的分段转写（如 `aud_03@00:12-00:25`）

#### Scenario: 术语表增强减少技术专有名词误转写
- **WHEN** 执行音频转写且当前会话存在项目文件名、高频符号或活跃资产标题
- **THEN** 管线 MUST 将精简术语表注入转写提示/热词参数，降低中英文代码标识符误识别率

### Requirement: Cross-Modal Reference Linking and On-Demand Asset Inspection
系统 SHALL 在 `WorkingMemory.assetLinks` 中维护跨模态关联边，并暴露 `inspect_asset(asset_id, target, question)` 工具支持 Agent 按需重新加载历史图片区域、文档页图或音频片段。

#### Scenario: 跨模态指代问答准确串联多模态资产
- **WHEN** 用户连续提交报错截图（`img_01`）、需求文档（`doc_02`）与语音指令（`aud_03`：“按文档第 4 页改掉图里这个弹窗的逻辑”）
- **THEN** 系统 SHALL 自动建立 `aud_03 → img_01 / doc_02#p4` 的关联边并关联相关代码文件，后续轮次以省略句追问时跨模态指代准确率 SHALL 达到或超过 88%

#### Scenario: 通过 `inspect_asset` 按需精看已卸载历史资产
- **WHEN** 历史图片或文档页已被卸载为语义卡片，而当前问题需要核对图中小字或某页架构图细节
- **THEN** Agent MUST 可调用 `inspect_asset(asset_id, target, question)` 精准读取原图（或指定页/裁剪区域/音频时间段）并将结论写入观察结果，而不重新永久塞满整个历史窗口
