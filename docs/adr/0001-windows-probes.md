# 首个平台与原生验证边界

选定 Windows x64，以当前工作机的 WebView2、凭据管理器和语音服务完成首个闭环。选择 macOS 的原生实现及安装测试留待取得目标硬件后执行。

验证页通过 libloading 绑定固定的 PDFium C API，以验证 DLL 的实际加载路径、生命周期、文本与字符坐标。正式解析服务在 Phase 04 评估 pdfium-render。PDFium 126.0.6462.0 取自 pypdfium2 4.30.0 win_amd64，仅用于固定的仓内样本；接入用户文件前需更新到经维护的版本并复测。Windows 英文 TTS 以 System.Speech 运行固定样句，Phase 08 另行实现句级事件、取消及恢复。

依赖精确版本以 pnpm-lock.yaml 和 src-tauri/Cargo.lock 为准。PDFium 的许可证、依赖声明来自同一 wheel，存放在 src-tauri/resources/licenses。开发构建动态链接 OpenSSL。发行阶段需验证原生依赖在干净系统上的分发。
