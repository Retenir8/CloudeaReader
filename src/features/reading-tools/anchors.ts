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
export type Capture = {
  text: SelectedText;
  box: DOMRect;
  spans?: MarkSelection[];
};
export type Viewports = (
  page: number,
) => { current: PageViewport; original: PageViewport } | undefined;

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

function within(range: Range, host: HTMLElement) {
  const part = range.cloneRange();
  if (!host.contains(part.startContainer)) part.setStart(host, 0);
  if (!host.contains(part.endContainer))
    part.setEnd(host, host.childNodes.length);
  return part;
}
function context(part: Range, host: HTMLElement) {
  const prefix = document.createRange();
  prefix.selectNodeContents(host);
  prefix.setEnd(part.startContainer, part.startOffset);
  const suffix = document.createRange();
  suffix.selectNodeContents(host);
  suffix.setStart(part.endContainer, part.endOffset);
  return {
    prefix: Array.from(prefix.toString()).slice(-64).join(""),
    suffix: Array.from(suffix.toString()).slice(0, 64).join(""),
  };
}
export function captureSelection(
  root: HTMLElement,
  viewports: Viewports,
): Capture | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1)
    return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;
  const quote = range.toString().trim();
  if (!quote || Array.from(quote).length > 4000) return null;
  const box = range.getBoundingClientRect();
  const spans: MarkSelection[] = [];
  const paragraph = closest(range.startContainer, "[data-reflow-text]");
  if (paragraph) {
    const paragraphs = root.querySelectorAll<HTMLElement>("[data-reflow-text]");
    for (const element of paragraphs) {
      if (!range.intersectsNode(element)) continue;
      const part = within(range, element);
      const raw = part.toString(),
        quote = raw.trim();
      const block = element.closest<HTMLElement>("[data-block]");
      if (!block || !quote) continue;
      const offset = document.createRange();
      offset.selectNodeContents(element);
      offset.setEnd(part.startContainer, part.startOffset);
      const startOffset = Array.from(
        offset.toString() + raw.slice(0, raw.length - raw.trimStart().length),
      ).length;
      spans.push({
        selection: {
          quote,
          pageIndex: Number(block.dataset.page),
          blockId: block.dataset.block,
          startOffset,
          endOffset: startOffset + Array.from(quote).length,
          regions: [],
        },
        ...context(part, element),
      });
    }
  } else {
    const first = closest(
      range.startContainer,
      ".pdf-host .page[data-page-number]",
    );
    const last = closest(
      range.endContainer,
      ".pdf-host .page[data-page-number]",
    );
    if (!first || !last) return null;
    const start = Number(first.getAttribute("data-page-number")),
      end = Number(last.getAttribute("data-page-number"));
    if (end - start >= 32) return null;
    for (let page = start; page <= end; page++) {
      const element = root.querySelector<HTMLElement>(
        `.pdf-host .page[data-page-number="${page}"]`,
      );
      const layer =
        element?.querySelector<HTMLElement>(".ocr-text-layer") ??
        element?.querySelector<HTMLElement>(".textLayer");
      const viewport = viewports(page - 1);
      if (!element || !layer || !viewport || !range.intersectsNode(layer))
        continue;
      const part = within(range, layer);
      const quote = part.toString().trim();
      if (!quote) continue;
      const bounds = element.getBoundingClientRect();
      const pdfRegions = Array.from(part.getClientRects()).flatMap((rect) => {
        const visible = intersectPage(rect, bounds);
        return visible ? [toPdfRect(visible, viewport.current)] : [];
      });
      if (!pdfRegions.length || pdfRegions.length > 128) return null;
      const regions = pdfRegions.map((rect) =>
        fromPdfRect(rect, viewport.original),
      );
      spans.push({
        selection: { quote, pageIndex: page - 1, regions },
        pdfRegions,
        ...context(part, layer),
      });
    }
  }
  if (!spans.length || spans.length > 32) return null;
  return { box, text: spans[0].selection, spans };
}
import type { PageViewport } from "pdfjs-dist";
import { fromPdfRect, toPdfRect } from "./geometry";
import type { MarkSelection } from "./annotations";
