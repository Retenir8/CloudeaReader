import { useState, type PointerEvent } from "react";
import { intersectPage, type Capture } from "../reading-tools/anchors";

type Point = { x: number; y: number };

function frameBetween(start: Point, end: Point) {
  return new DOMRect(
    Math.min(start.x, end.x),
    Math.min(start.y, end.y),
    Math.abs(start.x - end.x),
    Math.abs(start.y - end.y),
  );
}

function extract(page: HTMLElement, frame: DOMRect): Capture | null {
  const bounds = page.getBoundingClientRect();
  const region = intersectPage(frame, bounds);
  if (!region || frame.width < 4 || frame.height < 4) return null;
  const textLayer = page.querySelector(".textLayer");
  if (!textLayer) return null;
  const words: string[] = [];
  let length = 0;
  const range = document.createRange();
  for (const span of textLayer.querySelectorAll("span")) {
    if (
      !span.firstChild ||
      span.childNodes.length !== 1 ||
      span.firstChild.nodeType !== Node.TEXT_NODE ||
      !intersectPage(span.getBoundingClientRect(), frame)
    )
      continue;
    const text = span.firstChild.textContent ?? "";
    for (const match of text.matchAll(/\S+/gu)) {
      range.setStart(span.firstChild, match.index);
      range.setEnd(span.firstChild, match.index + match[0].length);
      const rect = range.getBoundingClientRect();
      const x = rect.left + rect.width / 2,
        y = rect.top + rect.height / 2;
      if (
        x < frame.left ||
        x > frame.right ||
        y < frame.top ||
        y > frame.bottom
      )
        continue;
      length += match[0].length + 1;
      if (length > 4000) return null;
      words.push(match[0]);
    }
  }
  if (!words.length) return null;
  return {
    box: frame,
    text: {
      quote: words.join(" "),
      pageIndex: Number(page.dataset.pageNumber) - 1,
      regions: [region],
    },
  };
}

export function FrameSelection({
  complete,
  cancel,
}: {
  complete: (selection: Capture | null) => void;
  cancel: () => void;
}) {
  const [stroke, setStroke] = useState<{
    start: Point;
    end: Point;
    page: HTMLElement;
  }>();
  function start(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0) return;
    const { clientX: x, clientY: y } = event;
    const page = document
      .elementsFromPoint(x, y)
      .map((node) => node.closest<HTMLElement>(".pdf-host [data-page-number]"))
      .find((node) => !!node);
    if (!page) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setStroke({ start: { x, y }, end: { x, y }, page });
  }
  const frame = stroke && frameBetween(stroke.start, stroke.end);
  return (
    <div
      className="frame-overlay"
      role="group"
      aria-label="框选 PDF 文字"
      onPointerDown={start}
      onPointerMove={(e) => {
        if (stroke && e.isPrimary)
          setStroke({ ...stroke, end: { x: e.clientX, y: e.clientY } });
      }}
      onPointerUp={(e) => {
        e.stopPropagation();
        if (stroke && e.isPrimary)
          complete(
            extract(
              stroke.page,
              frameBetween(stroke.start, { x: e.clientX, y: e.clientY }),
            ),
          );
      }}
      onPointerCancel={cancel}
    >
      <div className="frame-instruction actions">
        拖动框选页面文字
        <button onPointerDown={(e) => e.stopPropagation()} onClick={cancel}>
          取消框选
        </button>
      </div>
      {frame && (
        <div
          className="frame-region"
          style={{
            left: frame.x,
            top: frame.y,
            width: frame.width,
            height: frame.height,
          }}
        />
      )}
    </div>
  );
}
