import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState, type RefObject } from "react";
import type { Rect, Viewports } from "./anchors";
import { fromPdfRect, toPdfRect } from "./geometry";

export type OcrPage = {
  pageIndex: number;
  state: "native" | "missing" | "uncertain" | "recognized";
  confidence: number | null;
};

type Word = {
  text: string;
  rect: Rect;
  confidence: number;
  spaceBefore: boolean;
};
type Layer = {
  rotation: number;
  confidence: number;
  lines: { words: Word[] }[];
};

export function useOcrPages(id: string, ready: boolean) {
  const [pages, setPages] = useState<OcrPage[]>([]);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!ready) return;
    let live = true;
    void invoke<OcrPage[]>("detect_ocr_pages", { id })
      .then((status) => {
        if (live) setPages(status);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [id, ready, version]);
  return { pages, version, refresh: () => setVersion((old) => old + 1) };
}

export function OcrLayer({
  id,
  status,
  host,
  viewports,
  revision,
}: {
  id: string;
  status: OcrPage;
  host: RefObject<HTMLDivElement | null>;
  viewports: Viewports;
  revision: number;
}) {
  const pageIndex = status.pageIndex;
  useEffect(() => {
    const viewer = host.current?.querySelector(".pdfViewer");
    if (!viewer) return;
    let live = true;
    let layer: Layer | null = null;
    let source: HTMLElement | null = null;
    let previous = "";
    const overlay = document.createElement("div");
    overlay.className = "textLayer ocr-text-layer";
    overlay.setAttribute("aria-label", "扫描页识别文字");
    const textMeasure = document.createElement("canvas").getContext("2d");
    let frame = 0;

    function render() {
      if (!live || !layer || !textMeasure || !viewer) return;
      const page = viewer.querySelector<HTMLElement>(
        `.page[data-page-number="${pageIndex + 1}"]`,
      );
      const vp = viewports(pageIndex);
      if (!page || !vp || !page.clientWidth || !page.clientHeight) return;
      if (source !== page) {
        if (source) resize.unobserve(source);
        source = page;
        resize.observe(page);
        previous = "";
      }
      if (overlay.parentElement !== page) page.append(overlay);
      const { clientWidth, clientHeight } = page;
      const signature = `${clientWidth}:${clientHeight}:${vp.current.rotation}`;
      if (signature === previous) return;
      previous = signature;
      const fragment = document.createDocumentFragment();
      for (const line of layer.lines) {
        for (const word of line.words) {
          if (word.spaceBefore) fragment.append(document.createTextNode(" "));
          const box = fromPdfRect(
            toPdfRect(word.rect, vp.original),
            vp.current,
          );
          const text = document.createElement("span");
          const vertical =
            (layer.rotation +
              vp.original.rotation -
              vp.current.rotation +
              360) %
              180 ===
            90;
          const font = Math.max(
            4,
            (vertical ? box.w * clientWidth : box.h * clientHeight) * 1.22,
          );
          textMeasure.font = `${font}px Arial, sans-serif`;
          const width = textMeasure.measureText(word.text).width;
          const horizontal = vertical
            ? box.h * clientHeight
            : box.w * clientWidth;
          const rotate =
            (vp.current.rotation -
              vp.original.rotation -
              layer.rotation +
              360) %
            360;
          const x = box.x + ([90, 180].includes(rotate) ? box.w : 0);
          const y = box.y + ([180, 270].includes(rotate) ? box.h : 0);
          text.textContent = word.text;
          text.style.left = `${x * 100}%`;
          text.style.top = `${y * 100}%`;
          text.style.fontSize = `${font}px`;
          text.style.transform = `rotate(${rotate}deg) scaleX(${horizontal / Math.max(1, width)})`;
          fragment.append(text);
        }
        fragment.append(document.createTextNode("\n"));
      }
      overlay.replaceChildren(fragment);
    }
    function schedule() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(render);
    }
    const resize = new ResizeObserver(schedule);
    const dom = new MutationObserver((changes) => {
      if (changes.some((change) => !overlay.contains(change.target)))
        schedule();
    });
    dom.observe(viewer, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-main-rotation", "data-loaded"],
    });
    void invoke<Layer | null>("get_ocr_layer", { id, page: pageIndex })
      .then((result) => {
        if (!live || !result) return;
        layer = result;
        schedule();
      })
      .catch(() => {});
    return () => {
      live = false;
      resize.disconnect();
      dom.disconnect();
      cancelAnimationFrame(frame);
      overlay.remove();
    };
  }, [host, id, pageIndex, revision, viewports]);
  return null;
}
