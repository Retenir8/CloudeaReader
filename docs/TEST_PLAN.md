### **11-A：全链路测试用例**

| 编号  | 测试场景      | 预期结果        |
| --- | --------- | ----------- |
| T01 | 首次启动      | 正常初始化本地数据   |
| T02 | 离线激活      | 无网络情况下完成验签  |
| T03 | 本地 PDF 导入 | 导入、加密、解析成功  |
| T04 | 重复导入      | 正确识别重复文献    |
| T05 | arXiv 导入  | 正常保存合法来源文献  |
| T06 | 双栏论文解析    | 重排后的阅读顺序正确  |
| T07 | 损坏 PDF    | 受控报错，不崩溃    |
| T08 | 扫描 PDF    | 原版可读，提示重排受限 |
| T09 | 双模阅读切换    | 保持当前语义阅读位置  |
| T10 | 文献重新打开    | 恢复上次阅读位置    |
| T11 | 图表悬停      | 显示对应的预览卡片   |
| T12 | 离线查词      | 不需要任何网络连接   |
| T13 | 生词收藏      | 原句及锚点绑定正确   |
| T14 | 宠物上下文问答   | 自动理解当前阅读段落  |
| T15 | 模型流式输出    | 正常增量渲染      |
| T16 | 取消模型请求    | 终止请求和后续输出   |
| T17 | 模型密钥错误    | 正确提示认证失败    |
| T18 | 断网或服务限流   | 正确反馈且允许重试   |
| T19 | TTS 连续朗读  | 当前句同步高亮     |
| T20 | 阅读统计      | 真实记录有效阅读时间  |
| T21 | 数据库被复制    | 无密钥时无法读取    |
| T22 | 授权文件被修改   | 验签失败        |
| T23 | 异常退出      | 重启后数据保持一致   |
| T24 | 大文件阅读     | 内存有界，不持续增长  |
| T25 | 纯离线模式     | 核心功能全部正常    |
| T26 | 恶意文献内容    | 不越权、不执行恶意指令 |
| T27 | 安装包全新安装   | 无开发环境也能正常运行 |
| T28 | 软件版本升级    | 用户文献及数据保持完整 |

### **11-B：发布构建检查**

```
pnpm lint
pnpm exec tsc --noEmit
pnpm test
pnpm build
```

```
cd src-tauri

cargo fmt --all -- --check
cargo clippy --all-targets -- -D warnings
cargo test
```

```
pnpm tauri build
```

Agent 必须根据实际项目建立上述脚本，不能只是把测试命令写进 README，却没有实现相应测试。

## Phase 00 本地复测

按 README.md 准备原生依赖；以下命令在项目根目录的 PowerShell 顺序运行。最后一项将实际调用系统英文语音并清理临时凭据。

```powershell
pnpm lint
pnpm test
pnpm build
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --locked --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --locked --manifest-path src-tauri/Cargo.toml
pnpm tauri build --debug --no-bundle
.\scripts\test-desktop.ps1
```

桌面检查读取 canvas 像素，比较首行文本层左右边缘（容差 5 CSS 像素），随后发送鼠标事件并核对完整选区。四项原生操作逐个从界面触发，任何错误文本、缺失 Channel 消息或超时均导致失败。
## Phase 01 验收任务

以 01-01 至 01-12 为范围。启动窗口时初始化本地资料库；验收覆盖密钥错误或缺失、加密块跨界读取及篡改、迁移失败回滚、重开恢复、并发初始化互斥、后台完整性检查的进度与取消，以及纯离线策略。固定样本回归仍由桌面脚本执行。
