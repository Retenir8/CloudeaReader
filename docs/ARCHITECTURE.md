# **三、项目整体架构设计**

## **3.1 系统架构图**

### **React 表现与交互层**

书架主页

PDF 阅读器

重排阅读器

伴读小宠物

划词浮层

设置与生词本

类型安全 IPC · Tauri Command / Channel

### **Rust 核心业务引擎**

授权管理

文献管理

解析引擎

锚点索引

本地词典

上下文引擎

AI 模型代理

TTS 调度

阅读统计

统一文献中间表示层 Document IR

章节 · 段落 · 句子 · 坐标 · 引用 · 语义锚点

**SQLCipher**

加密数据与索引

**系统钥匙串**

API Key 与数据密钥

**本地文献仓库**

PDF · 图表 · 加密缓存

**受控网络出口**

仅主动触发的导入与 AI

架构要求：React 可以维护界面状态、渲染状态与用户交互状态，但不得承担具有安全意义的业务判断。所有持久化操作、授权校验、文献读取权限及 AI 网络请求统一由 Rust 管理。

## **3.2 技术选型清单**

以下为建议选型。Agent 应在初始化阶段验证版本兼容性，再锁定依赖版本，不允许盲目安装大量第三方库。

| 功能          | 推荐技术                     |
| ----------- | ------------------------ |
| 包管理         | pnpm                     |
| 前端状态管理      | Zustand                  |
| 图标          | Lucide React             |
| 基础动效        | CSS Animation            |
| 列表虚拟化       | TanStack Virtual         |
| Markdown 渲染 | react-markdown           |
| 数学公式渲染      | KaTeX                    |
| PDF 前端渲染    | pdfjs-dist               |
| PDF 后端解析    | pdfium-render            |
| HTML 结构化解析  | scraper                  |
| 异步运行时       | tokio                    |
| HTTP 请求     | reqwest                  |
| 数据序列化       | serde / serde_json       |
| 加密数据库       | rusqlite + SQLCipher     |
| 系统凭据库       | keyring                  |
| 数字签名        | ed25519-dalek            |
| 哈希          | sha2                     |
| 密钥派生        | hkdf                     |
| 敏感内存清理      | zeroize                  |
| 文件加密        | chacha20poly1305         |
| 流式任务取消      | tokio-util               |
| 离线朗读        | tts                      |
| 时间处理        | chrono                   |
| 前端测试        | Vitest + Testing Library |
| Rust 测试     | cargo test               |
| HTTP 模拟测试   | wiremock                 |

PDFium 需要对应的原生动态库，不能仅安装 Rust crate 就默认跨平台部署成功。Agent 必须在技术验证阶段验证其版本、二进制架构、打包路径和许可证。





## **3.3 推荐项目目录结构**

```
CloudeaReader/
├── AGENTS.md
├── README.md
├── CHANGELOG.md
├── package.json
├── pnpm-lock.yaml
│
├── docs/
│   ├── PRD.md
│   ├── ARCHITECTURE.md
│   ├── DESIGN_SYSTEM.md
│   ├── DOCUMENT_IR.md
│   ├── IPC_CONTRACT.md
│   ├── DATABASE_SCHEMA.md
│   ├── SECURITY.md
│   ├── TEST_PLAN.md
│   ├── ROADMAP.md
│   ├── PROGRESS.md
│   └── adr/
│
├── src/
│   ├── app/
│   ├── pages/
│   │   ├── Bookshelf/
│   │   ├── Reader/
│   │   ├── Vocabulary/
│   │   ├── Statistics/
│   │   ├── Settings/
│   │   └── Activation/
│   │
│   ├── features/
│   │   ├── library/
│   │   ├── pdf-reader/
│   │   ├── reflow-reader/
│   │   ├── selection/
│   │   ├── anchor-preview/
│   │   ├── dictionary/
│   │   ├── pet/
│   │   ├── ai-chat/
│   │   └── tts/
│   │
│   ├── components/
│   ├── stores/
│   ├── hooks/
│   ├── services/
│   │   └── ipc/
│   ├── types/
│   ├── styles/
│   └── assets/
│       └── pet/
│
├── src-tauri/
│   ├── Cargo.toml
│   ├── Cargo.lock
│   ├── tauri.conf.json
│   ├── capabilities/
│   ├── migrations/
│   ├── resources/
│   │   ├── pdfium/
│   │   └── dictionary/
│   │
│   └── src/
│       ├── main.rs
│       ├── lib.rs
│       ├── state.rs
│       ├── error.rs
│       │
│       ├── commands/
│       ├── domain/
│       │   ├── document.rs
│       │   ├── anchor.rs
│       │   └── vocabulary.rs
│       │
│       ├── storage/
│       ├── library/
│       ├── parser/
│       │   ├── pdf.rs
│       │   ├── html.rs
│       │   ├── layout.rs
│       │   ├── references.rs
│       │   └── anchors.rs
│       │
│       ├── dictionary/
│       ├── context/
│       ├── ai/
│       │   ├── providers/
│       │   ├── router.rs
│       │   ├── streaming.rs
│       │   └── prompts.rs
│       │
│       ├── tts/
│       ├── statistics/
│       └── security/
│
├── tests/
│   ├── fixtures/
│   ├── integration/
│   └── e2e/
│
└── scripts/
    ├── check
    ├── test
    └── build
```

独立的授权签发工具 `CloudeaReader-License-Tool` 必须置于另一个私有仓库或隔离的开发环境中，不与客户端共同打包，也不向客户端 Agent 提供生产私钥。
