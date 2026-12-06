import { useLayoutEffect, useState, type RefObject } from "react";

export function useReaderViewport(
  root: RefObject<HTMLElement | null>,
  page: number,
  reflow: boolean,
) {
  const [gutter, setGutter] = useState({ left: 0, docked: false });
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    let frame = 0;
    let content: Element | null = null;
    function measure() {
      const next = element!.querySelector(
        reflow ? ".reflow article" : `.pdfViewer [data-page-number="${page}"]`,
      );
      if (next !== content) {
        if (content) resize.unobserve(content);
        content = next;
        if (content) resize.observe(content);
      }
      const box = content?.getBoundingClientRect();
      const pane = element!.getBoundingClientRect();
      const width = pane.width;
      const left = box ? Math.floor(box.left - pane.left) : 0;
      const chatSpace = width >= 1440 ? 312 : width >= 1240 ? 288 : 280;
      const docked =
        !!box &&
        width >= 1180 &&
        left >= 248 &&
        pane.right - Math.ceil(box.right) >= chatSpace;
      setGutter((old) =>
        old.left === left && old.docked === docked ? old : { left, docked },
      );
    }
    function schedule() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    }
    const resize = new ResizeObserver(schedule);
    resize.observe(element);
    const viewer = element.querySelector(".pdfViewer");
    const pages = new MutationObserver(schedule);
    if (viewer) pages.observe(viewer, { childList: true });
    element.addEventListener("scroll", schedule, true);
    measure();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      pages.disconnect();
      element.removeEventListener("scroll", schedule, true);
    };
  }, [root, page, reflow]);
  return gutter;
}
