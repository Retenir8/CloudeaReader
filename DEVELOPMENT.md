# CloudeaReader 开发指南

## 项目结构

| 目录 | 职责 |
| --- | --- |
| `src/pages` 和 `src/features` | React 界面。书架、PDF 原版与重排、阅读工具、金毛和报告 |
| `src-tauri/src/commands` | Tauri 请求入口及异步任务调度 |
| `src-tauri/src/parser` 和 `src-tauri/src/library` | PDFium 提取、阅读结构、图表定位和 PDF 副本导出 |
| `src-tauri/src/storage` 和 `src-tauri/migrations` | SQLCipher、原文来源、批注、派生索引和按序迁移 |
| `src-tauri/src/ai` | 模型配置、发送范围预览、提供方接入和结果验证 |
| `scripts` | 依赖准备、Windows 构建和回归测试 |

PDF.js 渲染原版页面。Rust 提取文本和坐标，并通过统一的 SourceAnchor 关联搜索、批注、翻译与报告证据。OCR 在本地引擎进程运行，识别文本和坐标写入加密库。PDF 导出创建独立副本。

## Windows 开发环境

使用 Node.js 24、pnpm 10、Rust MSVC x64、Visual Studio C++ 工具链、WebView2、Python 和 OpenSSL 3 x64 开发库。将 `OPENSSL_DIR` 指向含 `include` 和 `lib` 的目录，并将对应的 `bin` 加入 `PATH`。

~~~powershell
pnpm install --frozen-lockfile
.\scripts\prepare-native.ps1
pnpm tauri dev
~~~

`pnpm tauri dev` 启动开发服务器。安装候选使用 Tauri 打包的前端资源。

## 验证与打包

~~~powershell
pnpm lint
pnpm test
pnpm build
cargo test --offline --locked --manifest-path src-tauri/Cargo.toml
cargo clippy --offline --locked --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
pnpm tauri build --debug --no-bundle
.\scripts\test-desktop.ps1 -Mode full
.\scripts\test-desktop.ps1 -Mode refinements
~~~

打包前在用于构建的 Python 环境安装 `conda-package-handling`，再执行 `.\scripts\build-windows.ps1`。脚本核对原生依赖校验和、生成许可清单并输出 NSIS 安装候选。干净账户可用 `scripts/test-windows-installer.ps1` 验证安装和卸载。已有安装的账户可用 `scripts/test-windows-payload.ps1` 在工作区独立解包并验证原生辅助程序。

开发流程以 [路线图](docs/ROADMAP.md)、[进度记录](docs/PROGRESS.md)、[架构](docs/ARCHITECTURE.md)、[数据库结构](docs/DATABASE_SCHEMA.md)、[IPC 契约](docs/IPC_CONTRACT.md) 和 [回归计划](docs/TEST_PLAN.md) 为准。当前 Windows 候选的范围见 [验收报告](docs/reports/RESEARCH_UI_RELEASE.md)。

## 发布范围

源码提交包含应用代码、迁移、构建脚本、工程文档和应用运行所需的资源。安装器与校验文件作为 GitHub Release 附件交付。签发私钥、许可证实例、机器码、API Key、用户资料库、私人 PDF、原始设计附件及测试运行产物保存在本地。详见 [安全设计](docs/SECURITY.md)。

发布候选从干净工作树构建。构建时用 Rust 的 `--remap-path-prefix` 映射工作区、用户目录和 Rust 缓存的绝对路径。上传前解包并核对文件清单、原生辅助程序、嵌入路径和依赖许可证，计算最终安装文件的 SHA-256。GitHub 发布页按版本提供安装说明、平台要求与测试范围。
