## **4.1 文献中间表示层 Document IR**

统一使用以下层级表示一篇文献：

所有阅读功能通过统一锚点关联原文，而不是依赖当前页面的 DOM 结构。

建议定义以下基础类型，Rust 为权威数据来源，TypeScript 类型通过工具生成或契约测试保持一致。

```
type BlockType =
  | "heading"
  | "paragraph"
  | "figure"
  | "table"
  | "equation"
  | "reference"
  | "caption"
  | "footnote";

interface SourceAnchor {
  documentId: string;
  sourceId: string;
  revision: string;
  blockId: string;
  sentenceId?: string;

  // Unicode code point 范围，统一转换
  startOffset?: number;
  endOffset?: number;

  // 文本匹配失败时的辅助恢复信息
  quote?: string;
  prefix?: string;
  suffix?: string;

  // PDF 页面归一化坐标
  regions?: PageRegion[];
}

interface PageRegion {
  pageIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface DocumentBlock {
  id: string;
  documentId: string;
  sectionId?: string;
  type: BlockType;
  text: string;
  order: number;
  anchor: SourceAnchor;
  confidence: number;
}
```

需要明确：

- PDF 页码内部统一从 0 开始。
- 坐标统一为页面左上角原点的归一化坐标，处理页面旋转及 CropBox。
- 前端通过 PDF.js viewport 完成坐标转换，不直接使用 Rust 提取的原始 PDF 坐标。
- 文献重新解析时必须维护版本号及旧锚点迁移机制，避免已有生词和阅读记录失效。
- arXiv HTML 与 PDF 可能存在结构差异，应采用文本匹配建立映射，不能假设两者段落一一对应。

PDF.js 提供自定义范围加载与 viewport 转换相关接口，可用于大文件按需读取和锚点映射。



## 解释与恢复

字符范围采用左闭右开区间，按 Unicode 码点计数。进入 DOM 时转换为 UTF-16 单元。页码展示时加一；旋转及裁剪后才映射到左上原点归一化矩形。源版本变化时先尝试块和原句，再用前后文和页区恢复。多候选且无法确认时标记未解析，保留旧锚点。
