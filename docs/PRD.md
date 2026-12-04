## **1.1 项目基本定义**

正式产品名称为 **CloudeaReader**。

| 项目属性   | 定义                                       |
| ------ | ---------------------------------------- |
| 产品类型   | 本地桌面端学术文献阅读软件                            |
| 核心用户   | 高校学生、研究生、科研人员、英文文献阅读者                    |
| 核心价值   | 沉浸阅读、原位理解、AI 共读                          |
| 桌面框架   | Tauri v2                                 |
| 前端     | React + TypeScript + Vite + Tailwind CSS |
| 后端     | Rust + Tokio                             |
| 数据库    | SQLCipher + rusqlite                     |
| PDF 渲染 | PDF.js                                   |
| PDF 解析 | Rust + PDFium                            |
| AI 架构  | BYOK，多模型适配器                              |
| 运行方式   | Local-first，无自建云端服务                      |
| 目标平台   | Windows、macOS，首期选择一种完成闭环                 |
| 设计风格   | 极简、低干扰、全屏沉浸                              |

## 范围与版本

首个平台为 Windows x64。0.1 的目标是从本地 PDF 导入、加密保存、原版阅读到重启恢复的闭环。0.2 至 1.0 的交付边界见 ROADMAP.md。OCR 全覆盖、整库 RAG、云账号和跨设备同步留在本路线之外。
