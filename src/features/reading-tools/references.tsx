import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import type { Anchor, Rect } from "./anchors";
import { errorMessage } from "../../services/ipc";

export type Mention = {
  blockId: string;
  start: number;
  end: number;
  key: string;
  label: string;
};
type Target = { anchor: Anchor; region: Rect | null; caption: string };
type Trigger = { key: string; label: string; box: DOMRect };
export type ReferenceTrigger = (
  mention: Mention,
  box: DOMRect,
  pin: boolean,
) => void;

export function useMentions(id: string, page: number, ready: boolean) {
  const [data, setData] = useState<{ page: number; mentions: Mention[] }>();
  useEffect(() => {
    if (!ready) return;
    let active = true;
    void invoke<Mention[]>("get_reference_mentions", { id, page })
      .then((mentions) => {
        if (active) setData({ page, mentions });
      })
      .catch(() => {
        if (active) setData(undefined);
      });
    return () => {
      active = false;
    };
  }, [id, page, ready]);
  return data?.page === page ? data.mentions : [];
}

export function useReferencePreview() {
  const [shown, setShown] = useState<Trigger>();
  const [fixed, setFixed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hovered = useRef<string | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  function open(mention: Mention, box: DOMRect, pin: boolean) {
    if (fixed && !pin) return;
    const identity = [mention.key, box.left, box.top].join(":");
    if (!pin && hovered.current === identity) return;
    hovered.current = identity;
    clearTimeout(timer.current);
    const trigger = { key: mention.key, label: mention.label, box };
    if (pin) {
      setFixed(true);
      setShown(trigger);
      return;
    }
    timer.current = setTimeout(() => setShown(trigger), 200);
  }
  function leave() {
    if (fixed || !hovered.current) return;
    clearTimeout(timer.current);
    hovered.current = undefined;
    timer.current = setTimeout(() => setShown(undefined), 180);
  }
  function close() {
    clearTimeout(timer.current);
    hovered.current = undefined;
    setFixed(false);
    setShown(undefined);
  }
  return {
    shown,
    fixed,
    open,
    leave,
    close,
    hold: () => clearTimeout(timer.current),
    pin: () => setFixed(true),
  };
}

export function referenceUnderPointer(
  target: EventTarget,
  x: number,
  y: number,
  mentions: Mention[],
) {
  if (
    !(target instanceof HTMLElement) ||
    !target.closest(".textLayer") ||
    target.childNodes.length !== 1 ||
    target.firstChild?.nodeType !== Node.TEXT_NODE
  )
    return;
  const text = target.textContent ?? "";
  for (const mention of mentions) {
    let at = text.indexOf(mention.label);
    while (at >= 0) {
      const range = document.createRange();
      range.setStart(target.firstChild, at);
      range.setEnd(target.firstChild, at + mention.label.length);
      const box = range.getBoundingClientRect();
      if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom)
        return { mention, box };
      at = text.indexOf(mention.label, at + mention.label.length);
    }
  }
}

function RegionImage({
  pdf,
  pageIndex,
  region,
}: {
  pdf: PDFDocumentProxy;
  pageIndex: number;
  region: Rect;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState("正在渲染…");
  useEffect(() => {
    let active = true;
    let task: RenderTask | undefined;
    async function render() {
      const page = await pdf.getPage(pageIndex + 1);
      const element = canvas.current;
      if (!active || !element) return;
      const size = page.getViewport({ scale: 1 });
      const scale = Math.min(
        6,
        1100 / (size.width * region.w),
        900 / (size.height * region.h),
      );
      const viewport = page.getViewport({ scale });
      element.width = Math.ceil(viewport.width * region.w);
      element.height = Math.ceil(viewport.height * region.h);
      const context = element.getContext("2d");
      if (!context) throw new Error("无法渲染局部区域");
      task = page.render({
        canvas: element,
        canvasContext: context,
        viewport,
        transform: [
          1,
          0,
          0,
          1,
          -viewport.width * region.x,
          -viewport.height * region.y,
        ],
      });
      await task.promise;
      if (active) setStatus("");
    }
    void render().catch(() => {
      if (active) setStatus("无法渲染局部区域，可跳到原文");
    });
    return () => {
      active = false;
      task?.cancel();
    };
  }, [pdf, pageIndex, region]);
  return (
    <>
      <canvas ref={canvas} hidden={!!status} aria-label="PDF 局部预览" />
      {status && <p role="status">{status}</p>}
    </>
  );
}

export function ReferencePreview({
  id,
  trigger,
  fixed,
  pdf,
  close,
  jump,
  hold,
  leave,
  pin,
}: {
  id: string;
  trigger: Trigger;
  fixed: boolean;
  pdf: PDFDocumentProxy | null;
  close: () => void;
  jump: (anchor: Anchor) => void;
  hold: () => void;
  leave: () => void;
  pin: () => void;
}) {
  const [target, setTarget] = useState<Target | null>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void invoke<Target | null>("get_reference_target", { id, key: trigger.key })
      .then((value) => {
        if (active) setTarget(value);
      })
      .catch((e) => {
        if (active) setError(errorMessage(e));
      });
    return () => {
      active = false;
    };
  }, [id, trigger.key]);
  const width = Math.min(350, window.innerWidth - 24);
  const left = Math.max(
    12,
    Math.min(trigger.box.left, window.innerWidth - width - 12),
  );
  const above = trigger.box.top > window.innerHeight / 2;
  return (
    <aside
      className="reading-popover reference-card"
      aria-label="引用预览"
      style={{
        left,
        width,
        ...(above
          ? { bottom: window.innerHeight - trigger.box.top + 8 }
          : { top: trigger.box.bottom + 8 }),
      }}
      onPointerEnter={hold}
      onPointerLeave={leave}
    >
      <header className="actions">
        <strong>{trigger.label}</strong>
        {!fixed && <button onClick={pin}>固定</button>}
        <button onClick={close} aria-label="关闭引用预览">
          ×
        </button>
      </header>
      {target ? (
        <>
          <p>{target.caption}</p>
          {target.region && pdf ? (
            <RegionImage
              pdf={pdf}
              pageIndex={target.anchor.pageIndex}
              region={target.region}
            />
          ) : (
            /^(figure|table):/.test(trigger.key) && (
              <p>无法可靠定位完整区域，可跳到图表注释</p>
            )
          )}
          <button onClick={() => jump(target.anchor)}>
            查看原文 · 第 {target.anchor.pageIndex + 1} 页
          </button>
        </>
      ) : (
        <p role="status">
          {error ||
            (target === null ? "无法可靠定位引用目标" : "正在查找引用…")}
        </p>
      )}
    </aside>
  );
}
