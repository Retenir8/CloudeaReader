# Phase 02 · 文献书架与导入

2026-12-05，Windows x64。Phase 01 验收报告已归档至 reports/PHASE_01.md。

## 功能与实测

- 02-01 至 02-05、02-09 至 02-11。Windows 桌面调试版通过原生文件选择器两次导入同一样本，只生成一条书架记录。打开原文后渲染单页，返回书架后删除成功。Rust 测试验证内容去重、题录合并、标签保留、损坏输入、两种生词删除策略及待回收密文的重启清理。前端测试覆盖搜索和排序。
- 02-06 至 02-08。真实请求取得 arXiv 1706.03762 的 PDF（2,215,244 字节）并检测到 HTML。Crossref 返回 DOI 10.1371/journal.pone.0000308 的题录；仅通过 Europe PMC 查询时未取得全文。加入 PLOS ONE 出版方入口后，同一测试取得 91,408 字节的 PDF。其余 DOI 继续查询 Europe PMC；无法取得全文时保留题录。
- 验证命令为 pnpm lint、pnpm test（3 项）、cargo test --offline --locked（12 项通过，默认忽略 3 项）、cargo test --offline --locked remote::live -- --ignored --nocapture（2 项）、cargo clippy --offline --locked --all-targets -- -D warnings、pnpm tauri build --debug --no-bundle 和 scripts/test-desktop.ps1。桌面回归还验证了 PDF 文本选择、字符坐标、加密库重开、系统凭据与英文朗读。
- 范围限制：单文件上限 64 MiB，目前书架预览会在内存中组装完整 PDF。文件选择器已实测，系统文件拖放及下载中断未做单独的桌面故障注入。远程提供方可用性随时间变化。

下一阶段为 Phase 03，首先将原文预览迁移到按需读取并验证跨块读取、退出取消以及本地 Worker。

## Phase 03 进行中

03-01、03-02 已接入书架原文入口。PDF.js 使用本地打包的 Worker，经 PDFDataRangeTransport 请求 Rust 的认证范围读取，默认块大小为 64 KiB，单次 IPC 最多 1 MiB。退出阅读时销毁加载任务。03-03 已接入原文 Canvas 和 TextLayer。Windows 调试构建及桌面导入、打开、检测实际文本、返回和删除流程已通过。尚待长文献性能、选区定位及后续任务验收。

## Phase 03 Windows 验收

以 PDF.js PDFViewer 管理连续滚动、近页渲染和 Canvas 淘汰。支持适宽、缩放、跳页、主题、自动隐藏工具栏、原生全屏、快捷键菜单和文本选择。阅读页及 PDF 坐标加密入库，与文献一同删除。固定 10 MiB / 128 页样本在本机调试版首个文本层为 171 ms；跳至第 64 页时 Canvas 少于 20 个，关闭重开后恢复第 64 页。该样本的填充数据不代表复杂图版论文。桌面回归通过。产品范围更新为 v1.0，暂缓 Phase 08 及有声测试。
