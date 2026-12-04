# CloudeaReader

面向英文学术文献的本地桌面阅读器。当前版本提供 Windows x64 技术验证窗口。窗口内可以拖选本地样本，并逐项实测 PDFium、SQLCipher、Windows 凭据管理器及系统英文朗读。

## 开发启动

需要 Node.js 24、pnpm 10、Rust MSVC x64、Visual Studio C++ 工具链、WebView2、Python 及 OpenSSL 3 x64 开发库。设置 `OPENSSL_DIR` 为含 include 和 lib 的目录，将其 bin 目录加入 PATH。本机使用 D:\anaconda3\Library。

```powershell
pnpm install --frozen-lockfile
.\scripts\prepare-native.ps1
pnpm tauri dev
```

仅预览前端可运行 `pnpm dev`。桌面调试构建使用 `pnpm tauri build --debug --no-bundle`。此阶段使用固定随附样本，数据库及凭据验证只创建临时数据。

## 推进入口

- [阶段路线与验收门槛](docs/ROADMAP.md)
- [当前阶段、测试证据与遗留项](docs/PROGRESS.md)
- [完整开发方案](docs/SPEC.md)
- [项目协作约定](AGENTS.md)

## Phase 01 已实现

Windows 验证窗口启动时会打开持久加密资料库。可在“本地资料库”查看就绪状态、保存网络偏好或逐块检查加密文献。锁定、凭据异常和文件损坏会显示对应错误。首次运行需要可用的 Windows 凭据管理器。完整验收结果见 docs/PROGRESS.md。
