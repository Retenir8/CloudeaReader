export type Rect = { x: number; y: number; w: number; h: number };
export type PageRegion = { pageIndex: number; rect: Rect };
export type Anchor = {
  documentId: string;
  sourceId: string;
  revision: string;
  blockId: string;
  pageIndex: number;
  startOffset: number;
  endOffset: number;
  quote: string;
  regions: Rect[];
};

export type SelectedText = {
  quote: string;
  pageIndex: number;
  blockId?: string;
  startOffset?: number;
  endOffset?: number;
  regions: Rect[];
};
export type Capture = { text: SelectedText; box: DOMRect };

export function intersectPage(box: DOMRect, page: DOMRect): Rect | undefined {
  if (!page.width || !page.height) return;
  const left = Math.max(box.left, page.left);
  const right = Math.min(box.right, page.right);
  const top = Math.max(box.top, page.top);
  const bottom = Math.min(box.bottom, page.bottom);
  if (right <= left || bottom <= top) return;
  return {
    x: (left - page.left) / page.width,
    y: (top - page.top) / page.height,
    w: (right - left) / page.width,
    h: (bottom - top) / page.height,
  };
}

function closest(node: Node, selector: string) {
  return (node instanceof Element ? node : node.parentElement)?.closest(
    selector,
  );
}

export function captureSelection(root: HTMLElement): Capture | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1)
    return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;
  const raw = range.toString();
  const quote = raw.trim();
  if (!quote || Array.from(quote).length > 4000) return null;
  const box = range.getBoundingClientRect();
  const paragraph = closest(range.startContainer, "[data-reflow-text]");
  const block = paragraph?.closest<HTMLElement>("[data-block]");
  if (paragraph && block && paragraph.contains(range.endContainer)) {
    const prefix = document.createRange();
    prefix.selectNodeContents(paragraph);
    prefix.setEnd(range.startContainer, range.startOffset);
    const startOffset = Array.from(
      prefix.toString() + raw.slice(0, raw.length - raw.trimStart().length),
    ).length;
    return {
      box,
      text: {
        quote,
        pageIndex: Number(block.dataset.page),
        blockId: block.dataset.block,
        startOffset,
        endOffset: startOffset + Array.from(quote).length,
        regions: [],
      },
    };
  }
  const page = closest(
    range.startContainer,
    ".pdf-host .page[data-page-number]",
  );
  if (!page || !page.contains(range.endContainer)) return null;
  const bounds = page.getBoundingClientRect();
  const regions = Array.from(range.getClientRects())
    .map((rect) => intersectPage(rect, bounds))
    .filter((region): region is Rect => !!region);
  if (!regions.length || regions.length > 128) return null;
  return {
    box,
    text: {
      quote,
      pageIndex: Number(page.getAttribute("data-page-number")) - 1,
      regions,
    },
  };
}
