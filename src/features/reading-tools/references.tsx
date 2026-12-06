import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import type { ImageFeed, ImageInput } from "../companion/ai";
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
type Picture = { pageIndex: number; region: Rect };
type Trigger = {
  key: string;
  label: string;
  box: DOMRect;
  source?: HTMLElement;
  picture?: Picture;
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
    openPicture(picture: Picture, box: DOMRect) {
      clearTimeout(timer.current);
      setFixed(true);
      setShown({ key: "picture", label: "图像预览", picture, box });
    },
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

export function RegionImage({
  pdf,
  pageIndex,
  region,
  useImage,
}: {
  pdf: PDFDocumentProxy;
  pageIndex: number;
  region: Rect;
  useImage?: (image: ImageInput) => void;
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
        8,
        1600 / (size.width * region.w),
        1200 / (size.height * region.h),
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
  function captureImage() {
    const source = canvas.current;
    if (!source || !useImage || status) return;
    const factor = Math.min(1, 1120 / Math.max(source.width, source.height));
    const cropped = document.createElement("canvas");
    cropped.width = Math.round(source.width * factor);
    cropped.height = Math.round(source.height * factor);
    const drawing = cropped.getContext("2d");
    if (!drawing) return;
    drawing.fillStyle = "white";
    drawing.fillRect(0, 0, cropped.width, cropped.height);
    drawing.drawImage(source, 0, 0, cropped.width, cropped.height);
    let dataUrl = cropped.toDataURL("image/jpeg", 0.84);
    if (dataUrl.length > 500_000)
      dataUrl = cropped.toDataURL("image/jpeg", 0.6);
    useImage({ dataUrl, pageIndex, region });
  }
  return (
    <>
      <canvas ref={canvas} hidden={!!status} aria-label="PDF 局部预览" />
      {status && <p role="status">{status}</p>}
      {useImage && !status && (
        <button className="quiet" onClick={captureImage}>
          请金毛解读图表
        </button>
      )}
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
  frame,
  hold,
  leave,
  pin,
  docked,
  gutter,
  cache,
  pane,
  reviewImage,
}: {
  id: string;
  trigger: Trigger;
  fixed: boolean;
  pdf: PDFDocumentProxy | null;
  close: () => void;
  jump: (anchor: Anchor, region: Rect | null, keepOpen?: boolean) => void;
  frame: (anchor: Anchor) => void;
  hold: () => void;
  leave: () => void;
  pin: () => void;
  docked: boolean;
  gutter: number;
  cache: Map<string, Target | null>;
  pane?: DOMRect;
  reviewImage?: (image: ImageFeed) => void;
}) {
  const [target, setTarget] = useState(() => cache.get(trigger.key));
  const [error, setError] = useState("");
  const [large, setLarge] = useState(!!trigger.picture);
  const table = trigger.key.startsWith("table:");
  const visual = /^(figure|table):/.test(trigger.key);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (trigger.picture || (!fixed && !docked) || cache.has(trigger.key))
      return;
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
  }, [id, trigger.key, trigger.picture, fixed, docked, cache]);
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
  const picture =
    trigger.picture ??
    (target?.region && {
      pageIndex: target.anchor.pageIndex,
      region: target.region,
    });
  const width = large ? Math.min(392, Math.max(224, gutter - 38)) : 224;
  return (
    <aside
      className="reading-popover reference-card"
      aria-label="引用预览"
      ref={panel}
      tabIndex={-1}
      data-docked={docked}
      data-enlarged={large}
      style={
        docked
          ? {
              left: gutter - width - 24,
              width,
              top: Math.max(
                74,
                Math.min(
                  trigger.box.top - (pane?.top ?? 0),
                  (pane?.height ?? window.innerHeight) * (large ? 0.26 : 0.51),
                ),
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
      {picture && pdf && (
        <RegionImage
          key={`${picture.pageIndex}:${JSON.stringify(picture.region)}`}
          pdf={pdf}
          pageIndex={picture.pageIndex}
          region={picture.region}
          useImage={
            reviewImage &&
            ((image) => reviewImage({ image, anchor: target?.anchor }))
          }
        />
      )}
      {trigger.picture ? (
        <small>原版 · 第 {trigger.picture.pageIndex + 1} 页</small>
      ) : target ? (
        <>
          <p>{target.caption}</p>
          {visual && !target.region && (
            <button onClick={() => frame(target.anchor)}>
              {table ? "定位表注并框选表格" : "定位图注并框选图像"}
            </button>
          )}
          {picture && (
            <button
              onClick={() => {
                if (!fixed) pin();
                setLarge(!large);
              }}
            >
              {large ? "缩小预览" : "放大预览"}
            </button>
          )}
          <button
            onClick={() => {
              const keepOpen = visual && !!target.region;
              if (keepOpen) {
                if (!fixed) pin();
                setLarge(true);
              }
              jump(target.anchor, target.region, keepOpen);
            }}
          >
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
