# CloudeaReader Windows 安装与使用

## 下载与校验

使用有仓库访问权限的 GitHub 账号打开 [v1.0.0-rc.2 发布页](https://github.com/Retenir8/CloudeaReader/releases/tag/v1.0.0-rc.2)，下载 Windows x64 安装器 `CloudeaReader_1.0.0-rc.2_x64-setup.exe` 及同名 `.sha256` 文件。需要 Windows x64 与 Microsoft Edge WebView2 运行时。

在下载目录打开 PowerShell，核对命令输出与校验文件的首列一致。

~~~powershell
Get-FileHash -Algorithm SHA256 -LiteralPath '.\CloudeaReader_1.0.0-rc.2_x64-setup.exe'
Get-Content -LiteralPath '.\CloudeaReader_1.0.0-rc.2_x64-setup.exe.sha256'
~~~

本版为未签名的预发行候选。校验后运行安装器，从 Windows 开始菜单打开 CloudeaReader。已有资料库可在升级前通过「设置 → 加密备份与恢复」导出备份并另行保管口令。

安装版可直接打开本地书架。若窗口显示 `localhost 拒绝连接`，请从开始菜单启动本版安装器部署的 CloudeaReader。开发目录中的可执行文件可能需要配合项目开发服务器使用。

## 功能入口

| 功能 | 入口 |
| --- | --- |
| 导入、归档与全库检索 | 书架的「导入文献」、文件夹、标签及检索范围 |
| 文内查找、目录、书签与历史 | 按 Ctrl+F 可查找正文。「导航」包含目录、书签和历史 |
| 高光、批注与图表定位 | 选中文字后使用划词工具，或点击正文中的图表引用 |
| 双语翻译 | 阅读工具栏的「中 / EN」或划词翻译 |
| 批注副本导出 | 「阅读设置 → 导出带标注 PDF」。副本可单独保存，原始 PDF 保持原样 |
| 文献标签与双文献对照 | 「阅读设置 → 文献标签与对照」 |
| 扫描识别 | 扫描页提示，或「阅读设置 → 识别扫描页」 |
| 金毛学术技能和精读报告 | 点击金毛或按 Ctrl+J，打开「学术阅读技能」或「单篇论文精读报告」 |
| 自定义快捷键 | 「设置 → 快捷键」。阅读时按住 Ctrl 并滚动鼠标滚轮可缩放 |

本地书架、阅读、高光、批注、词典、统计和备份安装后即可使用。精读报告支持整理真实原文、查看架构图、跳转原文和保存加密草稿。当前候选暂缓 AI 自动生成精读报告。

## 可选的 OCR 与 AI 配置

扫描识别使用本地 Tesseract 5。安装 Windows x64 引擎，并准备英文 `eng` 或中英混合 `chi_sim+eng` 语言数据。安装 `osd` 可启用方向识别。安装完成后重新打开「识别扫描页」面板检查资源。文献识别在本机运行。

使用模型时，在「设置 → AI 共读 · BYOK」配置本机 Ollama 或远程模型。本机 Ollama 需要运行服务并准备模型。远程模型需要配置 API Key、允许按需联网并导入有效授权。应用在发送前展示实际目标和文献范围。配置模型前即可查看金毛技能清单及使用离线精读草稿。

详细验收范围见 [Windows 候选验收报告](docs/reports/RESEARCH_UI_RELEASE.md)，源代码构建见 [开发指南](DEVELOPMENT.md)。
