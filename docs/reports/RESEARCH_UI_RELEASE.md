# CloudeaReader 研究扩展 Windows 候选验收

2026-12-06，Windows x64。研发验收使用本地 RC1，GitHub 交付为 RC2。

本轮以完整前端体验为交付范围。文内及全库检索、目录与书签、双语翻译、标注 PDF 导出、双文献对照、扫描识别、金毛学术技能和精读报告均有实际入口。精读报告可在没有模型配置时整理原文摘录、查看 PDF 局部架构图、编辑组件表和训练／推理流程、填写数据集并保存草稿。自动生成、模型分批分析及重试按最新范围暂缓。英文或中英混合 OCR 使用本地 Tesseract 5 及语言包。

## Windows 前端与资料库

- WebView2 运行完整桌面回归，覆盖原版与重排、图表定位、视口稳定、四色高光、批注、词典、计时、加密资料库、系统凭据和原有 AI 确认链路。此前各阶段的专项同时验证独立标签、真实本地翻译、Chrome 和 Edge 打开的可编辑导出副本、离线 OCR 和金毛能力。
- 精读报告专项验证原始提示词逐字一致、真实证据引用、原图裁切、组件和数据集笔记、数据流、历史重开与删除，以及定位后恢复报告滚动位置。以 WebView2 的设备模拟运行 1440、1280、1180、1000、800 CSS 像素，DPR 1、1.5、2，默认近白、护眼、深色，共 45 种组合。核对对话框边缘、宽度和可操作控件，验证 Tab 与 Esc。
- 前端 lint、前端 5 项、Rust 44 项、Clippy、Tauri 调试构建均通过。2 项联网测试默认忽略。SQLCipher 单测覆盖旧版迁移、备份恢复、草稿重开及来源隔离。
- 对独立复制的 013 版加密测试资料库运行真实 Windows 桌面升级，成功重新打开 128 页 PDF 并恢复第 64 页。

## 安装候选

- 交付文件为 `release/CloudeaReader_1.0.0-rc.1_ResearchUI_x64-setup.exe`，25,503,951 字节。SHA-256 为 `a804c8097dc5d63d239da496aa3fe920e854412bfbc0dc5ef2a314624029a1ff`，同目录提供校验文件。Authenticode 状态为 `NotSigned`。
- 包内运行资源经 NSIS 解包验证。在只包含 Windows 系统目录的 PATH 下运行发布版辅助程序，成功解析实际 PDF 并生成 1733 × 533 的 OCR 输入栅格。PDFium、OpenSSL、离线词典和依赖许可证齐全。复测脚本为 `scripts/test-windows-payload.ps1`。
- 当前 Windows 账户已有 CloudeaReader。使用独立目录解包验收以保留现有安装。正式签名、干净 Windows 环境的安装卸载、生产授权、商业模型及 macOS 待验收。Phase 04 的复杂跨栏解析保持 PARTIAL。

## GitHub 预发行 RC2

- 交付 `CloudeaReader_1.0.0-rc.2_x64-setup.exe`，25,497,377 字节。SHA-256 为 `56de9bdd9e72451d83a8c3e727b92ce0d501ccd6eee1c8b365c6f3f15d60c2f9`。Authenticode 状态为 `NotSigned`。
- 从独立提交构建 Windows NSIS 候选并映射本机编译路径。前端 lint 与 5 项测试通过，Rust 42 项通过、2 项联网测试忽略。隔离解包后实跑 PDF 解析与 1733 × 533 OCR 栅格生成，并核对程序、依赖、词典和许可证清单。
- RC2 延续前面的 Windows 界面验收范围。本次发布复验使用解包方式，现有安装保留。下载、平台要求、升级和功能入口见 [安装说明](../../INSTALL.md)。
