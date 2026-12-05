import type { PageViewport } from "pdfjs-dist";
import type { Rect } from "./anchors";

type Pair = readonly [number, number];
function box(first: Pair, second: Pair): Rect {
  const x = Math.min(first[0], second[0]);
  const y = Math.min(first[1], second[1]);
  return {
    x,
    y,
    w: Math.abs(first[0] - second[0]),
    h: Math.abs(first[1] - second[1]),
  };
}
export function toPdfRect(rect: Rect, viewport: PageViewport): Rect {
  const [l, b, r, t] = viewport.viewBox;
  const map = (x: number, y: number): Pair => {
    const [u, v] = viewport.convertToPdfPoint(
      x * viewport.width,
      y * viewport.height,
    );
    return [
      Math.max(0, Math.min(1, (u - l) / (r - l))),
      Math.max(0, Math.min(1, (t - v) / (t - b))),
    ];
  };
  return box(map(rect.x, rect.y), map(rect.x + rect.w, rect.y + rect.h));
}
export function fromPdfRect(rect: Rect, viewport: PageViewport): Rect {
  const [l, b, r, t] = viewport.viewBox;
  const map = (x: number, y: number): Pair => {
    const [u, v] = viewport.convertToViewportPoint(
      l + x * (r - l),
      t - y * (t - b),
    );
    return [u / viewport.width, v / viewport.height];
  };
  return box(map(rect.x, rect.y), map(rect.x + rect.w, rect.y + rect.h));
}
export function absoluteRect(rect: Rect, bounds: DOMRect) {
  return new DOMRect(
    bounds.left + rect.x * bounds.width,
    bounds.top + rect.y * bounds.height,
    rect.w * bounds.width,
    rect.h * bounds.height,
  );
}
export function rangeAtCodepoints(el: HTMLElement, start: number, end: number) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let cursor = 0;
  let started = false;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const text = Array.from(node.textContent ?? "");
    const limit = cursor + text.length;
    if (!started && limit > start) {
      range.setStart(node, text.slice(0, start - cursor).join("").length);
      started = true;
    }
    if (started && limit >= end) {
      range.setEnd(node, text.slice(0, end - cursor).join("").length);
      return range;
    }
    cursor = limit;
  }
}
