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
type Trigger = {
  key: string;
  label: string;
  box: DOMRect;
  source?: HTMLElement;
};
export type ReferenceTrigger = (
  mention: Mention,
  box: DOMRect,
  pin: boolean,
  source?: HTMLElement,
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
  const restored = useRef(false);
  const cache = useRef(new Map<string, Target | null>()).current;
  useEffect(() => () => clearTimeout(timer.current), []);
  function open(
    mention: Mention,
    box: DOMRect,
    pin: boolean,
    source?: HTMLElement,
  ) {
    if (restored.current || (fixed && !pin)) return;
    const identity = [mention.key, box.left, box.top].join(":");
    if (!pin && hovered.current === identity) return;
    hovered.current = identity;
    clearTimeout(timer.current);
    const trigger = { key: mention.key, label: mention.label, box, source };
    if (pin) {
      setFixed(true);
      setShown(trigger);
      return;
    }
    timer.current = setTimeout(() => setShown(trigger), 200);
  }
  function leave() {
    if (fixed || (!hovered.current && !shown)) return;
    clearTimeout(timer.current);
    hovered.current = undefined;
    timer.current = setTimeout(() => setShown(undefined), 650);
  }
  function close(restoreFocus = false) {
    clearTimeout(timer.current);
    hovered.current = undefined;
    setFixed(false);
    setShown(undefined);
    if (restoreFocus) {
      restored.current = true;
      shown?.source?.focus({ preventScroll: true });
      restored.current = false;
    }
  }
  return {
    shown,
    fixed,
    open,
    leave,
    close,
    cache,
    hold: () => clearTimeout(timer.current),
    pin: () => {
      clearTimeout(timer.current);
      setFixed(!fixed);
    },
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
  docked,
  gutter,
  cache,
}: {
  id: string;
  trigger: Trigger;
  fixed: boolean;
  pdf: PDFDocumentProxy | null;
  close: () => void;
  jump: (anchor: Anchor, region: Rect | null) => void;
  hold: () => void;
  leave: () => void;
  pin: () => void;
  docked: boolean;
  gutter: number;
  cache: Map<string, Target | null>;
}) {
  const [target, setTarget] = useState(() => cache.get(trigger.key));
  const [error, setError] = useState("");
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if ((!fixed && !docked) || cache.has(trigger.key)) return;
    let active = true;
    void invoke<Target | null>("get_reference_target", { id, key: trigger.key })
      .then((value) => {
        if (!active) return;
        if (cache.size >= 16) {
          const oldest = cache.keys().next();
          if (!oldest.done) cache.delete(oldest.value);
        }
        cache.set(trigger.key, value);
        setTarget(value);
      })
      .catch((e) => {
        if (active) setError(errorMessage(e));
      });
    return () => {
      active = false;
    };
  }, [id, trigger.key, fixed, docked, cache]);
  useEffect(() => {
    if (fixed) panel.current?.focus({ preventScroll: true });
  }, [fixed, trigger]);
  if (!fixed && !docked)
    return (
      <button
        className="reference-peek"
        onClick={pin}
        onPointerEnter={hold}
        onPointerLeave={leave}
        onFocus={hold}
        onBlur={leave}
      >
        查看 {trigger.label}
      </button>
    );
  return (
    <aside
      className="reading-popover reference-card"
      aria-label="引用预览"
      ref={panel}
      tabIndex={-1}
      data-docked={docked}
      style={
        docked
          ? {
              left: gutter - 248,
              top: Math.max(
                74,
                Math.min(trigger.box.top, window.innerHeight * 0.51),
              ),
            }
          : undefined
      }
      onPointerEnter={hold}
      onPointerLeave={leave}
      onFocus={hold}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) leave();
      }}
    >
      <header className="actions">
        <strong>{trigger.label}</strong>
        <button aria-pressed={fixed} onClick={pin}>
          {fixed ? "取消固定" : "固定"}
        </button>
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
          <button onClick={() => jump(target.anchor, target.region)}>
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
