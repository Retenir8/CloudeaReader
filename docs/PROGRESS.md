# Phase 02 · 文献书架与导入

2026-12-05，Windows x64。Phase 01 验收报告已归档至 reports/PHASE_01.md。

## 功能与实测

- 02-01 至 02-05、02-09 至 02-11。Windows 桌面调试版通过原生文件选择器两次导入同一样本，只生成一条书架记录。打开原文后渲染单页，返回书架后删除成功。Rust 测试验证内容去重、题录合并、标签保留、损坏输入、两种生词删除策略及待回收密文的重启清理。前端测试覆盖搜索和排序。
- 02-06 至 02-08。真实请求取得 arXiv 1706.03762 的 PDF（2,215,244 字节）并检测到 HTML。Crossref 返回 DOI 10.1371/journal.pone.0000308 的题录；仅通过 Europe PMC 查询时未取得全文。加入 PLOS ONE 出版方入口后，同一测试取得 91,408 字节的 PDF。其余 DOI 继续查询 Europe PMC；无法取得全文时保留题录。
- 验证命令为 pnpm lint、pnpm test（3 项）、cargo test --offline --locked（12 项通过，默认忽略 3 项）、cargo test --offline --locked remote::live -- --ignored --nocapture（2 项）、cargo clippy --offline --locked --all-targets -- -D warnings、pnpm tauri build --debug --no-bundle 和 scripts/test-desktop.ps1。桌面回归还验证了 PDF 文本选择、字符坐标、加密库重开、系统凭据与英文朗读。
- 范围限制：单文件上限 64 MiB，目前书架预览会在内存中组装完整 PDF。文件选择器已实测，系统文件拖放及下载中断未做单独的桌面故障注入。远程提供方可用性随时间变化。

下一阶段为 Phase 03，首先将原文预览迁移到按需读取并验证跨块读取、退出取消以及本地 Worker。
