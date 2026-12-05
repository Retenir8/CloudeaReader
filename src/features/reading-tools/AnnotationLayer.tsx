import { useEffect, useState, type RefObject } from "react";
import type { Viewports } from "./anchors";
import {
  absoluteRect,
  fromPdfRect,
  rangeAtCodepoints,
  toPdfRect,
} from "./geometry";
import type { Annotation } from "./annotations";

type Placement = { record: Annotation; rects: DOMRect[]; bounds: DOMRect };
type Open = (records: Annotation[], box: DOMRect) => void;
export function AnnotationLayer({
  root,
  records,
  page,
  reflow,
  viewports,
  open,
  compact,
  quiet,
}: {
  root: RefObject<HTMLElement | null>;
  records: Annotation[];
  page: number;
  reflow: boolean;
  viewports: Viewports;
  open: Open;
  compact: boolean;
  quiet: boolean;
}) {
  const [placements, setPlacements] = useState<Placement[]>([]);
  const [unmapped, setUnmapped] = useState<Annotation[]>([]);
  useEffect(() => {
    const reader = root.current;
    const container = reader?.querySelector<HTMLElement>(
      reflow ? ".reflow" : ".pdf-host",
    );
    if (!container || !reader) return;
    const viewport = () => {
      const visible = container.getBoundingClientRect();
      const byRecord: Placement[] = [];
      const missing: Annotation[] = [];
      for (const record of records) {
        const rects: DOMRect[] = [];
        let bounds: DOMRect | undefined;
        let matched = false;
        let current = false;
        for (const span of record.spans) {
          const position = span.anchor.pageIndex;
          if (reflow && position === page - 1) current = true;
          if (Math.abs(position - page + 1) > 12) continue;
          if (reflow) {
            if (!span.anchor.blockId || position !== page - 1) continue;
            const text = container.querySelector<HTMLElement>(
              `[data-block="${CSS.escape(span.anchor.blockId)}"] [data-reflow-text]`,
            );
            const range =
              text &&
              rangeAtCodepoints(
                text,
                span.anchor.startOffset,
                span.anchor.endOffset,
              );
            if (!range || range.toString() !== span.anchor.quote) continue;
            matched = true;
            bounds = container
              .querySelector("article")
              ?.getBoundingClientRect();
            rects.push(...Array.from(range.getClientRects()));
          } else {
            const node = container.querySelector<HTMLElement>(
              `.page[data-page-number="${position + 1}"]`,
            );
            const v = viewports(position);
            if (!node || !v) continue;
            const pageBox = node.getBoundingClientRect();
            if (pageBox.bottom < visible.top || pageBox.top > visible.bottom)
              continue;
            bounds = pageBox;
            const normalized = span.pdfRegions.length
              ? span.pdfRegions
              : span.anchor.regions.map((r) => toPdfRect(r, v.original));
            rects.push(
              ...normalized.map((r) =>
                absoluteRect(fromPdfRect(r, v.current), pageBox),
              ),
            );
          }
        }
        const onScreen = rects.filter(
          (r) =>
            r.bottom > Math.max(visible.top, 0) &&
            r.top < Math.min(visible.bottom, window.innerHeight) &&
            r.right > visible.left &&
            r.left < visible.right,
        );
        if (bounds && onScreen.length)
          byRecord.push({ record, rects: onScreen, bounds });
        if (reflow && current && !matched) missing.push(record);
      }
      setPlacements(byRecord);
      setUnmapped(missing);
    };
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(viewport);
    };
    const observer = new MutationObserver(schedule);
    observer.observe(container, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "class"],
    });
    const size = new ResizeObserver(schedule);
    size.observe(container);
    container.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    schedule();
    return () => {
      size.disconnect();
      observer.disconnect();
      cancelAnimationFrame(frame);
      container.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [root, records, page, reflow, viewports]);
  useEffect(() => {
    const reader = root.current;
    if (!reader) return;
    const select = (event: MouseEvent) => {
      if (
        window.getSelection()?.isCollapsed === false ||
        !(event.target instanceof Element) ||
        event.target.closest(
          "button,[role=button],.reading-popover,.annotation-edge,.reading-toolbar,.reader-menu",
        ) ||
        !event.target.closest(".pdf-host,.reflow")
      )
        return;
      const hits = placements.filter(({ rects }) =>
        rects.some(
          (r) =>
            event.clientX >= r.left &&
            event.clientX <= r.right &&
            event.clientY >= r.top &&
            event.clientY <= r.bottom,
        ),
      );
      if (!hits.length) return;
      event.stopPropagation();
      open(
        hits.map(({ record }) => record),
        hits[0].rects[0],
      );
    };
    reader.addEventListener("click", select, true);
    return () => reader.removeEventListener("click", select, true);
  }, [root, placements, open]);

  const notes = placements
    .filter(({ record }) => record.note.trim())
    .sort((a, b) => a.rects[0].top - b.rects[0].top);
  let y = 76;
  const overflow: Annotation[] = [];
  return (
    <>
      <div className="annotation-paint" aria-hidden="true">
        {placements.flatMap(({ record, rects }) =>
          rects.map((r, i) => (
            <span
              key={record.id + ":" + i}
              data-mark={record.id}
              data-color={record.color}
              style={{
                left: r.left,
                top: r.top,
                width: r.width,
                height: r.height,
              }}
            />
          )),
        )}
      </div>
      {!quiet && (
        <div className="annotation-edge">
          {notes.map(({ record, rects, bounds }) => {
            const full =
              !compact &&
              window.innerWidth >= 1180 &&
              window.innerWidth - bounds.right >= 198;
            const width = full ? 174 : 36,
              height = full ? 62 : 36;
            const top = Math.max(y, rects[0].top);
            if (top > window.innerHeight - 112 - height) {
              overflow.push(record);
              return null;
            }
            y = top + height + 8;
            return (
              <button
                className={full ? "margin-note" : "margin-note compact"}
                data-color={record.color}
                key={record.id}
                aria-label="打开页边批注"
                style={{
                  left: Math.min(
                    bounds.right + 14,
                    window.innerWidth - width - 12,
                  ),
                  top,
                  width,
                  height,
                }}
                onClick={(event) =>
                  open([record], event.currentTarget.getBoundingClientRect())
                }
              >
                <i />
                {full && <span>{record.note}</span>}
              </button>
            );
          })}
          {!!(overflow.length + unmapped.length) && (
            <button
              className="margin-overflow"
              onClick={(e) =>
                open(
                  [...overflow, ...unmapped],
                  e.currentTarget.getBoundingClientRect(),
                )
              }
            >
              {unmapped.length
                ? `原版批注 ${unmapped.length}`
                : `${overflow.length} 条批注`}
            </button>
          )}
        </div>
      )}
    </>
  );
}
