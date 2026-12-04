# Phase 00 开发验收报告

## 一、本阶段目标

在 Windows x64 的真实 Tauri 窗口内，从同一固定 PDF 验证可选择的文本和原生字符坐标，打通加密数据库、系统凭据、Channel 及离线英文语音。以此决定是否具备进入核心存储阶段的条件。

## 二、任务完成情况

| 任务 | 状态 | 依据 |
|---|---|---|
| 00-01 环境 | DONE | Node 24.15、pnpm 10.33、Rust/Cargo 1.99、Git 2.45、MSVC x64 实机编译 |
| 00-02 至 00-04 工程、工具及错误处理 | DONE | Tauri 2.13、React 19、TypeScript、Vite、Tailwind，带类型的 IPC 和统一错误封装 |
| 00-05 至 00-06 规格与开发流程 | DONE | docs 下的模块契约、路线、测试计划及根目录 AGENTS.md |
| 00-07 PDF.js | DONE | 桌面鼠标拖选得到完整的 Reading in context，选区左右边缘与画布墨迹相差 2.00 和 0.77 CSS 像素 |
| 00-08 PDFium | DONE | 从应用 resources 目录加载 x64 DLL。同一样本首字 R 的 PDF 边界为 (31.9,108.0)–(47.0,125.2) |
| 00-09 SQLCipher | DONE | 校验 cipher_version；创建并写入、关闭、错误密钥拒读、正确密钥重开得到 42 |
| 00-10 Windows 凭据 | DONE | 使用随机测试项写入、回读比对、删除 |
| 00-11 Command / Channel | DONE | React 读取桌面状态，四项原生验证均收到开始、结束消息及真实返回值 |
| 00-12 系统 TTS | DONE | Microsoft Zira Desktop 离线英文 Speak 调用完成 |
| 00-13 自动化入口 | DONE | 前端单测、Rust 测试与真实桌面冒烟脚本，复测命令见 TEST_PLAN.md |
| 00-14 阶段版本 | DONE | 独立阶段提交，以本报告所在的 Phase 00 提交为准 |

## 三、文件与职责

- src、public/specimen.pdf 实现验证界面、IPC 调用、可选择的 PDF 样本及前端测试。
- src-tauri 包含桌面入口、能力范围、四项原生验证、Rust 测试、依赖锁与原生库许可。后续阶段目录使用 .gitkeep 保留。
- scripts 包含固定版本原生库准备及桌面端到端测试。根目录配置固定前端依赖和开发命令。
- docs、README.md、AGENTS.md、CHANGELOG.md 保存规格、决策、阶段记录及启动方法。

## 四、实际测试结果

| 检查 | 结果 |
|---|---|
| pnpm lint / pnpm test | 代码检查通过，2 项前端测试通过 |
| pnpm build | TypeScript 检查与 Vite 生产构建通过；主 JS 约 643 kB，触发 Vite 体积提示 |
| cargo fmt / cargo test | 格式通过；3 项通过，1 项有声测试默认忽略，有声路径由桌面检查覆盖 |
| pnpm tauri build --debug --no-bundle | 成功生成嵌入前端的 cloudea-reader.exe |
| WebView2 桌面集成 | PDF 画布字形、选区边界、完整拖选、四项按钮及 Channel 返回均通过 |
| 既有版本回归 | 不适用，首个版本 |
| macOS、干净系统安装、发布签名 | NOT RUN，属于目标平台扩展及发布阶段 |

## 五、阶段验收

Phase 00 的 Windows 技术验证通过。当前页面仅开放固定样本和开发验证操作。后续阶段逐项复用本阶段的桌面冒烟测试。

## 六、遗留问题与范围

已修复 WebView2 文本层宽度与实际墨迹偏差。样本覆盖水平英文排版；旋转、双栏、混排、长文档及跨视图锚点仍须按 Phase 03–04 验证。系统语音结果来自完成回调路径，无人工音质评测。开发版依赖本机 OpenSSL 运行库，PDFium 版本与更新要求见 ADR 0001。

## 七、安全检查

PDFium DLL 仅从指定资源位置加载；准备脚本核对 SHA-256。应用未接入 AI、遥测或远程导入。测试数据不涉及用户文献或真实 API Key。桌面自动化仅在测试进程中启用本机调试端口。

## 八、项目状态

ROADMAP.md、CHANGELOG.md、IPC_CONTRACT.md 及相关规格已更新。00 已验收，01–11 待开发。

## 九、Git 阶段版本

提交主题为 `feat: establish CloudeaReader Windows feasibility baseline`。使用 `git log -1 --format=%H -- docs/PROGRESS.md` 查询提交标识。

## 十、下一阶段

获得确认后进入 Phase 01，先建立随机数据库密钥与 Windows 凭据库的生命周期，再验证迁移与加密文件的中断恢复。
