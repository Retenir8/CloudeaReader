# CloudeaReader UI V3 完整版验收

2026-12-06，Windows x64，Tauri / WebView2。开发以设计包的规格、令牌、任务书、验收记录和 21 张截图为准。现有工程基线为 `833b0ce`。

| 阶段 | 提交 | 实现与验证 |
| --- | --- | --- |
| A 分类书架 | `335b7e6` | 迁移 008。SQLCipher 目录、标签、组合检索、整理和导入关联。测试合并筛选、保留原文和目录循环校验。 |
| B 高光与批注 | `475e13d` | 迁移 009。存储 PDF 用户空间归一化坐标和来源锚点。测试标记、撤销、重排映射、90° 旋转和加密库重开。 |
| C 金毛伴读 | `6e2580d` | 打包七状态图片。桌面测试经实际 Tauri Channel 和 Rust 客户端连接本机 SSE 测试服务，验证发送预览、实时状态、取消及重试。 |
| D 引用定位与布局 | `cb3d1fe` | 真实图表裁剪、定位高亮及返回来源，重排连续加载。五种显示尺寸验证正文边界和滚动。 |
| E 全链路 | 本报告所在提交 | 生词、阅读记录、设置和离线激活页面。使用真实阅读记录呈现最近文献。 |

## 测试范围

- 实际桌面验证使用 10 MiB / 128 页本地 PDF。测试包含原生导入、重复导入、文献解析、删除、离线词典、来源回跳、资料库和凭据诊断。
- Windows 桌面全量回归通过。在 WebView2 DPR 1.5 下验证第 1、2 页联合选区分开写入锚点，并可一并撤销。真实阅读生成统计和最近文献，生词编辑保留来源，激活页的无效授权由 Rust 拒绝。
- 前端 5 项、Rust 29 项通过。TypeScript、ESLint、Prettier、Rustfmt、Clippy 和 Tauri 调试构建通过。Vite 报告现有 PDF.js 和主包的大体积提醒。
- 从 `833b0ce` 单独构建旧版调试应用并导入 PDF，保存到第 64 页。V3 随后用同一个隔离加密资料库打开 PDF 并恢复第 64 页。
- 1440×900、1280×800、1180×760、1000×760、800×560 测量重排正文 x、宽度和 scrollTop。宽窗支持引用与金毛同时停靠，窄窗互斥。在 1440×900 单独核对原版 PDF、护眼和深色主题。浮层开关时各项测量值一致。
- 样本及 SSE 测试服务存在于回归脚本。正式入口使用本地存储、PDF.js 和用户配置的实际模型。

## 验收边界

- 当前基线的正式功能未接入 TTS，延续项目先前暂缓听读的范围。
- 书架以 Rust 分页限制单批渲染数量，每页至多 60 条。重排视图按需连续加载后续页，起始页之前可用上一页跳转。重排标记回到原版时按解析器提供的行级区域定位。
- 两项外部题录提供方测试默认忽略。商业模型实网调用、实际生产授权文件安装、真实断网和 macOS/Linux 桌面回归未在本轮运行。授权签名、不可用凭据和加密恢复由现有 Rust 测试覆盖。
- 复杂跨栏样本、系统级多屏 DPI 切换、大规模书库、复杂版式的引用识别准确率仍需实样检验。本轮解析器及图表识别规则沿用现有实现。

## Windows 安装包

Windows x64 NSIS 构建通过，沿用当前项目的 `1.0.0-rc.1` 版本号。成品位于 `.runtime/CloudeaReader_UI_V3_1.0.0-rc.1_x64-setup.exe`，SHA-256 为 `0f3f006c1b4d15b8dca8c85569d38988194688bfc0eb711031680dd48bb23210`，Authenticode 状态为 `NotSigned`。发布版可执行文件实际解析了随仓库提供的单页 PDF。当前 Windows 账号已有 CloudeaReader，干净安装仍待独立环境验证。V3 包为本地候选。

复测可执行 `pnpm lint`、`pnpm test`、`cargo test --locked --offline --manifest-path src-tauri/Cargo.toml`、`cargo clippy --locked --offline --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`、`pnpm tauri build --debug --no-bundle` 和 `scripts/test-desktop.ps1`。设置 `CLOUDEA_UI_SCREENSHOTS=1` 时桌面回归在 `.runtime` 留存截图。
