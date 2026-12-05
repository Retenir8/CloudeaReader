## **4.2 数据库设计**

第一版数据库至少包含以下数据表：

| 数据表                  | 核心字段与用途                 |
| -------------------- | ----------------------- |
| `documents`          | ID、标题、作者、DOI、摘要、难度、解析状态 |
| `document_sources`   | 文献来源、文件哈希、版本、加密文件标识     |
| `sections`           | 章节标题、层级、顺序              |
| `document_blocks`    | 结构化段落、类型、顺序、置信度         |
| `sentences`          | 句子文本、所属段落、位置范围          |
| `anchors`            | 文本范围、页码、坐标、源版本          |
| `reference_targets`  | 图表、公式、参考文献的目标位置         |
| `reference_mentions` | 正文引用位置及目标关系             |
| `vocabulary`         | 单词、词义、熟练程度、用户笔记         |
| `vocabulary_sources` | 生词出现的论文、原句、锚点           |
| `tags`               | 学科或自定义标签                |
| `document_tags`      | 文献与标签关系                 |
| `reading_progress`   | 最后阅读锚点、页面位置、进度          |
| `reading_sessions`   | 开始时间、有效阅读秒数             |
| `ai_profiles`        | 模型名称、Base URL、凭据库引用     |
| `chat_sessions`      | AI 会话及所属文献，可选持久化        |
| `chat_messages`      | 对话内容及原文引用               |
| `settings`           | 用户偏好及阅读配置               |
| `schema_migrations`  | 数据库版本与迁移记录              |

API Key 不得出现在任何数据库字段中，只保存系统凭据库对应的索引标识。

SQLCipher 仅负责数据库文件的加密，原始 PDF、图表截图、临时解析文件和导出缓存必须另行处理，不能将数据库加密等同于整个应用目录加密。

## 当前阶段

临时验证库仅包含 proof(value INTEGER)。正式表在 Phase 01 引入版本化迁移。文献到来源、段落及阅读记录按文献 ID 关联；来源哈希用于去重。生词与来源分表以保留多处例句。迁移须在事务内更新版本，失败后保留原库。

## Phase 01 持久化

迁移文件 src-tauri/migrations/001_core.sql 创建 documents、document_sources、settings、schema_migrations。Repository 开启外键校验，以 IMMEDIATE 事务执行待应用脚本；版本写入 user_version 并登记 schema_migrations，与表修改一同提交。遇到更高版本停止打开。network_mode 默认 offline，写入使用绑定参数。

Windows 本地应用资料目录内，database/cloudeareader.db 保存 SQLCipher 数据，documents/<uuid>.enc 保存独立文献密文，cache/encrypted 为缓存保留目录，logs/app.log 仅接受枚举事件。Phase 02 负责导入流程以及数据库记录与文献文件的关联。

迁移 002_library.sql 增补作者、页数、警告和文件长度；identifiers、document_tags 保存来源标识与标签。vocabulary_sources 的外键在保留生词时随文献删除置空。blob_cleanup 记录已从数据库解绑、等待磁盘回收的密文。

## Phase 09 阅读记录

reading_activity 按阅读会话与记录时的本地日期合计，删除原文后时长仍保留。reading_pages 以文献和零起始页号累计有效阅读时间，随原文删除。两个计数在同一事务内修改。
