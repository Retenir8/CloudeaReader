# Phase 01 开发验收报告

## 一、目标

提供 Windows 本地持久化内核。验收依据为 SPEC.md 的 01-01 至 01-12。Phase 00 的实测记录归档于 reports/PHASE_00.md。

## 二、任务与结果

| 任务 | 状态 | 证据 |
|---|---|---|
| 01-01、02 全局状态、目录 | DONE | Tauri 管理 AppState，目录锁覆盖 Store 生命周期；重复打开返回 STORE_BUSY |
| 01-03 至 05 加密连接、随机密钥、凭据 | DONE | 首次启动从操作系统生成 256 位根密钥，在 Windows 凭据管理器保存并回读；两个桌面进程先后成功打开同一加密库 |
| 01-06、07 迁移与 Repository | DONE | v1 基础表、事务版本登记、设置读写。故障注入使未完成 DDL 及版本一起回滚 |
| 01-08 加密文献接口 | DONE | 固定内存分块写入、认证范围读取及完整性扫描。覆盖空文献、跨块、错误密钥、标签损坏和写入中断 |
| 01-09 日志脱敏 | DONE | 持久日志接口仅接受事件枚举；测试比对完整日志内容 |
| 01-10 后台任务 | DONE | 文献检查通过 Channel 上报进度、结束或错误；一次一个任务，取消按 UUID 隔离，在分块边界生效 |
| 01-11 纯离线策略 | DONE | 默认离线，设置重开后保留；策略测试覆盖后台及用户发起的请求。后续联网功能须复用此策略 |
| 01-12 授权检查接口 | DONE | 客户端默认未授权，测试许可实现仅在 cfg(test) 编译 |

## 三、主要改动

src-tauri/src/storage 管理凭据、迁移、日志及文献密文；src-tauri/migrations/001_core.sql 定义首版架构。policy.rs 和 tasks.rs 分别管理网络/许可策略与任务生命周期。commands/store.rs 连接 Rust 状态与 Tauri。前端 StoragePanel.tsx 提供资料库状态、离线偏好切换及检查/取消。scripts/smoke.mjs 已加入桌面资料库验收。

## 四、实际测试

| 检查 | 观测结果 |
|---|---|
| pnpm lint、pnpm test | 通过；2 项前端测试 |
| TypeScript、Vite、Tauri 调试构建 | 通过；生成 Windows x64 调试程序 |
| cargo fmt、cargo clippy --all-targets -- -D warnings | 通过 |
| cargo test --offline --locked | 7 项内核测试和 3 项 Phase 00 回归通过。另 1 项有声单测默认忽略，实际语音由桌面测试覆盖 |
| 桌面启动、关闭、重启 | 两次真实窗口均解锁资料库，完成空文献库检查；PDF 完整拖选、字符坐标、Channel、系统凭据与 Microsoft Zira 朗读回归通过 |
| 进程中断 | 独立子进程在一个加密块写入后直接退出（退出码 73），父进程重新获得目录锁，读取先前提交的 PDF，并扫描文献目录验证无样本明文头 |

## 五、验收结论

Phase 01 在 Windows x64 通过。错误密钥拒读；凭据缺失或不可用返回错误并保留现有数据；事务失败回滚；中断重启能读回此前提交的内容。桌面操作使用真实系统凭据，异常场景使用隔离测试目录。

## 六、边界与遗留项

中断可能留下未发布的加密临时文件，后续维护需回收其磁盘占用。测试采用进程退出，物理断电与磁盘损坏未实测。当前尚无用户密钥备份工具。正式导入及文件与文献记录的关联事务属于 Phase 02。macOS、发行签名与干净系统安装未运行。

## 七、安全检查

凭据回读失败不会切换到明文保存。应用普通日志不接收用户文本。开发验证未连接付费 AI。密钥派生域、认证文件格式和读取限制已记录在 SECURITY.md。

## 八、文档更新

README.md、CHANGELOG.md、ROADMAP.md、TEST_PLAN.md、DATABASE_SCHEMA.md、IPC_CONTRACT.md、SECURITY.md 与本报告已更新。

## 九、Git 版本

阶段提交主题为 `feat: add persistent encrypted storage core`。本报告随该版本提交。

## 十、下一阶段

Phase 02 文献书架与导入，验收重点为本地 PDF 入库、去重、远程获取失败降级和删除一致性。等待阶段确认。
