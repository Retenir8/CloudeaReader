# CloudeaReader

面向学术文献的本地桌面阅读器。Windows x64 候选版提供加密书架、原版 PDF 与重排阅读、离线英汉词典、文内引用、伴读共读、统计和加密备份。

## 开始阅读

1. 在书架选择「导入文献」。本地 PDF 上限为 64 MiB。导入 arXiv 或 DOI 前，在设置中启用「仅用户主动请求」。
2. 打开文献后使用「重排」切换阅读视图。扫描件和部分复杂页面使用原版。双栏顺序及图表定位的评测边界见进度记录。
3. 划词后可离线查词、收藏或询问宠物。生词本支持搜索、标签、熟练度和返回原文。用 Ctrl+J 唤醒伴读宠物。
4. 在书架的「阅读记录」中查看有效阅读时长并调整空闲阈值。阅读页设置中可查看难度和章节进度。

## 配置模型

安装后可以直接使用本地书架、PDF 阅读、批注、词典、统计和加密备份。默认使用纯离线模式。通过 arXiv 或 DOI 联网导入只需在设置中允许主动联网。

在「设置 → AI 共读 · BYOK」配置轻量或深度模型。使用本机 Ollama 需要先启动服务并准备模型，也可在模型配置中允许纯离线模式使用本机 Ollama。远程共读需要同时配置模型与 API Key、启用按需网络模式，并导入有效授权。每次发送前，伴读气泡会显示目标和将要发送的内容。

远程共读的授权凭证绑定机器码并可设置有效期。用户在「设置 → 离线授权」复制机器码交给签发方，再导入授权文件或粘贴授权内容。签发方使用独立环境中的 Ed25519 私钥签名，客户端用内置公钥离线验证。文献资料库由独立的本机密钥保护。模型 API Key 保存到系统凭据库。

## 备份与恢复

在「设置 → 加密备份与恢复」输入独立口令并导出文件。备份包含书架、PDF、生词和统计，另行保管口令。恢复时输入相同口令并选择文件。成功后打开恢复出的资料库，原资料库留在原位置。更换设备后需重新激活，系统凭据库中的 API Key 可能需要重新录入。

## Windows 开发和打包

需要 Node.js 24、pnpm 10、Rust MSVC x64、Visual Studio C++ 工具链、WebView2、Python 及 OpenSSL 3 x64 开发库。开发时设置 OPENSSL_DIR 为含 include 和 lib 的目录，并将其 bin 目录加入 PATH。

~~~powershell
pnpm install --frozen-lockfile
.\scripts\prepare-native.ps1
pnpm tauri dev
~~~

Windows 安装候选使用 NSIS。指定已安装 conda-package-handling 的 Python，构建脚本会校验上游 OpenSSL 包和原生 PDFium，生成发行许可清单。

~~~powershell
.\scripts\build-windows.ps1 -CondaPython <Python可执行文件>
~~~

## 项目资料

- [阶段路线和验收门槛](docs/ROADMAP.md)
- [实测进度与已知限制](docs/PROGRESS.md)
- [完整规格](docs/SPEC.md)
- [IPC 契约](docs/IPC_CONTRACT.md)
- [安全设计](docs/SECURITY.md)
