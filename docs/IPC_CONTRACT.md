## **4.3 前后端 IPC 接口**

禁止前端绕过 IPC 直接操作数据库、文件系统或大模型接口。

| 模块     | Rust Command                                                                |
| ------ | --------------------------------------------------------------------------- |
| 应用初始化  | `get_app_status`                                                            |
| 文献导入   | `import_local_pdf`、`import_remote_document`                                 |
| 文献管理   | `list_documents`、`get_document`、`delete_document`                           |
| 文献解析   | `start_parse`、`cancel_parse`、`get_parse_status`                             |
| PDF 阅读 | `get_pdf_info`、`read_pdf_range`                                             |
| 重排阅读   | `get_document_sections`、`get_document_blocks`                               |
| 锚点管理   | `resolve_anchor`、`get_anchor_preview`                                       |
| 本地词典   | `lookup_word`                                                               |
| 生词本    | `save_vocabulary`、`list_vocabulary`、`update_vocabulary`、`delete_vocabulary` |
| 视口感知   | `update_reading_context`                                                    |
| AI 共读  | `start_ai_request`、`cancel_ai_request`                                      |
| API 配置 | `save_ai_profile`、`test_ai_profile`、`delete_ai_profile`                     |
| TTS    | `start_tts`、`pause_tts`、`resume_tts`、`stop_tts`                             |
| 阅读记录   | `save_reading_progress`、`record_reading_activity`                           |
| 阅读统计   | `get_reading_statistics`                                                    |
| 离线授权   | `get_machine_code`、`activate_license`、`get_license_status`                  |

统一错误结构：

```
interface AppError {
  code: string;
  message: string;
  recoverable: boolean;
}
```

所有长时间任务采用 `taskId` + Tauri Channel + 取消机制。所有 IPC 输入都必须经过 Rust 参数校验。

Tauri v2 已提供 Command、Channel 及窗口能力权限机制，适合构建这一通信边界。



## Phase 00 已实现的开发接口

`get_app_status()` 返回产品名；React 启动时读取并显示连接状态。`run_probe({kind, events})` 接受 pdfium、storage、keyring、tts 四项，并通过 Channel<string> 发送开始及完成消息。返回字符串为实际观察结果，失败返回 AppError。此入口使用固定样本，不接收路径、SQL、脚本、密钥或文献内容。其余接口均为后续阶段契约。

## Phase 01 资料库与后台任务

桌面客户端启动时调用 `get_storage_status()` 解锁资料库，返回 `{networkMode: "offline" | "onDemand", licensed: boolean}`。业务层通过 AppState 独占资料库；旧的 get_app_status 返回值保持兼容。`set_network_mode({mode})` 在数据库事务提交后返回。调用方以返回结果确认保存。

`start_storage_check({events})` 返回 taskId 字符串，同一时间允许一个校验任务。Channel 依次报告 progress（verified 为已校验文件数）及一个 finished 或 failed 终态。空库可能在调用返回前收到终态。调用 `cancel_storage_check({taskId})` 发出协作式取消，终态错误码为 CANCELLED。普通错误均为 code、message、recoverable。凭据恢复、磁盘、密文认证及占用错误有独立错误码。

## Phase 02 书架接口

choose_pdf 和 library-drop 提供文件令牌。start_import 接受 local 或 remote 输入，通过 Channel 报告 progress、finished 或 failed。list_documents 返回书架卡片，set_document_tags 保存标签。delete_document 的 keep 参数控制是否保留生词来源。vocabulary_sources 返回来源可用状态。read_pdf_range 接受文献 id、start 和 count，返回二进制数据。

## Phase 04 解析与定位

start_parse({id, events}) 返回可取消的任务 ID。Channel 报告 progress、ready 或 failed。get_document_blocks({id, page}) 按从零开始的页号返回阅读顺序排列的文本块。块内 offsets 和 lines 使用 Unicode 码点偏移；行矩形采用左上角为原点的页内归一化坐标。resolve_anchor({anchor}) 校验来源，跨解析版本时只接受同页唯一引文。无法定位时返回错误，供界面退回原版。

## Phase 05 查词和引用

lookup_word({text}) 返回词目、音标和释义。bookmark_word({id, selection}) 从重排码点范围或原版页内矩形生成 SourceAnchor，保存收藏与来源。list_words()、edit_word({id, details})、delete_word({id}) 管理生词。get_reference_mentions({id, page}) 返回带 UTF-16 显示偏移的引用，get_reference_target({id, key}) 仅返回文档内唯一的目标。所有接口在本机处理。

## Phase 06 伴读宠物与阅读上下文

begin_reader_session({id}) 返回文献独立的会话 ID。sync_reader_context({sessionId, viewport, sequence}) 在 Rust 内存中保存最新上下文，包括视图、可见区域、文本块、章节和选区锚点。原版视图按 PDF 坐标与 IR 行相交，重排按可见块 ID 查找。关闭阅读时调用 end_reader_session({sessionId})。较旧会话无法写入或清理新会话。视口更新在前端防抖 250 ms。

调试版通过 start_pet_demo({sessionId, events}) 和 stop_pet_demo({sessionId, taskId}) 验证本机流式交互。演示只返回固定标注文本，发布构建中的演示入口返回未配置状态。此阶段无远程模型请求。

## Phase 07 模型请求

ai_profile/save_ai_profile/remove_ai_profile/test_ai_profile 管理两组模型配置。读取配置只返回 hasKey。测试连接只读取服务的模型列表。prepare_ai 从当前阅读会话及 SQLCipher 资料库生成一次性发送预览。send_ai 必须传入该预览 ID，采用 Channel 返回 started、delta、usage、completed、cancelled 或 error。cancel_ai 按会话和请求 ID 中止连接。关闭阅读会回收预览、请求和近期对话。

## Phase 09 阅读统计

reading_tick({sessionId, page, visible, idleMs}) 由阅读页定期调用，Rust 复核对应原生窗口的焦点与会话，通过单调时钟计算有效时长。reading_statistics() 返回累计和最近 84 天记录。reading_detail({id}) 返回章节进度和难度。set_reading_idle({seconds}) 修改空闲阈值。

## Phase 10 授权与备份

license_status 返回设备哈希、有效状态、权限与到期时间。install_license({file}) 接收授权信封，验签成功后写入加密设置。export_backup 和 import_backup 接收备份口令，由 Rust 打开原生文件选择器。恢复成功后前端重新打开活动资料库。

## UI V3

书架使用 `library_sidebar` 和 `query_library` 读取目录、标签、计数和文献列表。目录及标签分别通过 `save_folder`、`delete_folder`、`save_library_tag`、`delete_library_tag` 管理。`organize_documents` 事务更新归档与标签。原书架接口继续承担读取兼容性。

标记通过 `list_annotations`、`create_annotation`、`update_annotation` 和 `delete_annotation` 管理。`create_annotation` 接收按页或段落拆分的选区，Rust 按当前文献的源修订校验并生成原文锚点。图表等定位目标继续由 `get_reference_target` 取得。

Phase 06 的演示命令已撤下。金毛状态通过 `send_ai` 的真实 Channel 驱动，并以 `cancel_ai` 停止本次请求。外观通过 `get_pet_preferences`、`set_pet_preferences` 读写。`reading_statistics` 新增 `recent`，从加密库中的阅读记录与在库文献生成。

会话范围的 `get_ai_conversation({sessionId})` 返回当前文献最近 30 个已完成的问答。迁移 010 在 SQLCipher 保存问答及通过校验的来源锚点，删除文献时清除对应记录。`send_ai` 完成事件包含 `turn` 与 `saved`。附带历史须由用户主动开启，Rust 最多取最近 3 轮并将实际消息显示在发送预览中。

`get_shortcuts` 和 `set_shortcuts` 读写阅读与导入快捷键。Rust 拒绝冲突组合。金毛偏好的可选 `position` 字段保存窗口内归一化位置，旧记录按默认停靠位置打开。

## UI V3 · 书架

library_sidebar({scope}) 返回范围内标签计数与文件夹。query_library({query}) 在 Rust 中组合搜索、目录子树和标签交集。save_folder、delete_folder、save_library_tag、delete_library_tag 及 organize_documents 在加密数据库内执行。start_import 可附带 placement。

## UI V3 · 高光与批注

list_annotations、create_annotation、update_annotation、delete_annotation 基于文献 ID。create_annotation 接收多选区，Rust 重新生成该文献 SourceAnchor。原版分段额外存储 CropBox 归一化矩形和引文上下文，重排用 Unicode 码点偏移。推断位置不可用时保留原版回溯。

## Research Extension · R1 搜索

`search_library({requestId,query})` 按文献分组。`query` 包含 `folderId`（`all`、`unfiled` 或目录 ID）、`tagIds`、`query`、`field`（`all`、`metadata`、`body`、`note`）、`sort` 和 `offset`。结果附索引覆盖、字符片段和可用的原文锚点。`search_document_hits({requestId,query})` 按匹配记录分页，`query` 包含 `id`、`query`、`field` 和 `offset`。正文记录为段落，批注记录为关联标记。

`search_document({requestId,id,query,options})` 检索当前源修订的正文，`options` 包含 `caseSensitive`、`entireWord`。匹配在段落内，返回最多 500 项及截断状态。文本片段的 `start`、`end` 与锚点范围均使用 Unicode 码点。原版使用 PDF.js 查找，与重排的 SQLCipher 索引彼此独立。

`cancel_search({token})` 取消读取中的请求，`token` 为该请求 ID。`get_index_status({filter})` 报告完整、部分、缺少可靠文本层和待索引文献数量。`start_search_index({filter,events})` 返回后台任务 ID，可用 `cancel_storage_check` 取消。`filter` 包含 `folderId` 和 `tagIds`。Channel 发送已处理计数、失败计数及真实阶段。当前 PDF、文献 IR 和批注存储继续为权威来源。

## Research Extension · R2 阅读导航

原版内建目录通过 PDF.js 读取并解析内部目的地。`list_outline({document})` 返回现有 IR 中可信章节标题及原文锚点，供缺少内建目录时使用。`list_bookmarks({document})` 返回按页排序的书签和定位状态。`create_bookmark({document,input})` 接收书签名、PDF 位置及可选选区，Rust 校验同源后创建。`update_bookmark({document,id,name})`、`delete_bookmark({document,id})` 均检查文献归属。

`get_navigation_history({document})` 返回保存开关和记录。`save_navigation_history({document,history})` 只在开启保存时提交最多 100 条离散跳转。传 `null` 关闭并清理保存的历史。来源变化时旧记录回退到可验证的位置，连续滚动沿用原阅读进度存储。

## Research Extension · R3 中英翻译

`preview_translation({sessionId,request})` 根据会话中的原文构造预览。`request` 包含 `scope`（`selection`、`paragraph`、`section`、`document`）、`pageIndex`、可选的 `blockId` 或 `selection`、`language`（`zh`、`en`）、`tier` 和 `glossary`。响应显示目标服务、模型、系统提示、实际分批消息及缓存命中。待发送范围超预算时提示缩小范围。缓存可在禁止联网时读取。

`start_translation({sessionId,previewId,events})` 消费三分钟内的一次性预览。每批发送前重新检查 BYOK 配置和授权。Channel 提供批次进度、增量、已保存结果、失败和取消。`cancel_ai({sessionId,requestId})` 终止当前及后续批次。SQLCipher 缓存按来源修订、文本、目标语言、模型配置、术语表和提示词版本区分。`edit_cached_translation` 单独保存用户修订，`clear_translation_cache` 清理当前文献译文。

## Research Extension · R4 PDF 副本

`preview_annotated_pdf_export({document,options})` 返回页数、可导出注释数、逐段跳过原因、签名或权限状态，以及绑定原件和标注清单的 `stamp`。`options` 包含 `highlights` 与 `notes`。`export_annotated_pdf({confirmation,events})` 接收相同文献、选项、`stamp` 和 `allowSkipped`、`allowSignatureChange`。Rust 打开原生保存窗口，前端不传路径。

同一标注按页生成标准 PDF 注释，并保留已有原生注释。返回任务 ID 后可用 `cancel_storage_check` 停止。Channel 完成事件返回保存位置、写入数量、跳过项和原件哈希校验结果。新副本通过临时文件发布到尚未占用的路径。受权限限制文件、写入错误或校验失败会中止导出。扁平化目前不可用。
