import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { errorMessage } from "../../services/ipc";
import type { Mention, ReferenceTrigger } from "../reading-tools/references";
export interface Block {
  id: string;
  pageIndex: number;
  text: string;
  rect: { x: number; y: number; w: number; h: number };
  kind: string;
  confidence: number;
}
export function Reflow({
  id,
  page,
  pages,
  jump,
  original,
  initialY,
  exitRef,
  ready,
  indexMessage,
  mentions,
  onReference,
  leaveReference,
}: {
  id: string;
  page: number;
  pages: number;
  jump: (n: number) => void;
  original: (b?: Block) => void;
  initialY: number;
  exitRef: Ref<() => void>;
  ready: boolean;
  indexMessage: string;
  mentions: Mention[];
  onReference: ReferenceTrigger;
  leaveReference: () => void;
}) {
  const section = useRef<HTMLElement>(null),
    entry = useRef({ page, y: initialY });
  const [blocks, setBlocks] = useState<Block[]>([]),
    [status, setStatus] = useState(""),
    [font, setFont] = useState(20);
  const [lineHeight, setLineHeight] = useState(1.7);
  useEffect(() => {
    if (!ready) return;
    let live = true;
    setBlocks([]);
    invoke<Block[]>("get_document_blocks", { id, page: page - 1 })
      .then((b) => {
        if (live) {
          const uncertain = b.some((block) => block.confidence < 0.55);
          setBlocks(uncertain ? [] : b);
          setStatus(
            uncertain
              ? "本页文字映射或版面不可靠，请查看原版"
              : b.length
                ? ""
                : "本页缺少可重排文本，请查看原版",
          );
        }
      })
      .catch((e) => {
        if (live) setStatus(errorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [id, page, ready]);
  useEffect(() => {
    if (!blocks.length) return;
    const y = entry.current.page === page ? entry.current.y : 0;
    const target = blocks.find((b) => b.rect.y + b.rect.h >= y);
    const el = section.current?.querySelector<HTMLElement>(
      `[data-block="${target?.id}"]`,
    );
    if (el && section.current)
      section.current.scrollTop = Math.max(0, el.offsetTop - 110);
  }, [blocks, page]);
  function returnAtSelection() {
    const visible = Array.from(
      section.current?.querySelectorAll<HTMLElement>("[data-block]") ?? [],
    ).find((e) => e.getBoundingClientRect().bottom >= 110);
    original(blocks.find((b) => b.id === visible?.dataset.block));
  }
  useImperativeHandle(exitRef, () => returnAtSelection);
  return (
    <section className="reflow" ref={section}>
      <div className="reflow-nav">
        <button onClick={() => jump(page - 1)} disabled={page <= 1}>
          上一页
        </button>
        <span>
          {page} / {pages}
        </span>
        <button onClick={() => jump(page + 1)} disabled={page >= pages}>
          下一页
        </button>
        <label>
          字号{" "}
          <select value={font} onChange={(e) => setFont(+e.target.value)}>
            {[16, 18, 20, 24, 28].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <label>
          行距{" "}
          <select
            value={lineHeight}
            onChange={(e) => setLineHeight(+e.target.value)}
          >
            {[1.4, 1.7, 2, 2.3].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <button onClick={returnAtSelection}>查看原版</button>
      </div>
      {(indexMessage || status) && (
        <p role="status">{indexMessage || status}</p>
      )}
      <article style={{ fontSize: font, lineHeight }}>
        {blocks.map((b) => (
          <div
            key={b.id}
            data-block={b.id}
            data-page={b.pageIndex}
            className={"ir-" + b.kind}
          >
            <p data-reflow-text>
              <References
                text={b.text}
                mentions={mentions.filter((m) => m.blockId === b.id)}
                open={onReference}
                leave={leaveReference}
              />
            </p>
            <button
              title="定位原文"
              aria-label="定位原文"
              onClick={() => original(b)}
            >
              ↗
            </button>
          </div>
        ))}
      </article>
    </section>
  );
}

function References({
  text,
  mentions,
  open,
  leave,
}: {
  text: string;
  mentions: Mention[];
  open: ReferenceTrigger;
  leave: () => void;
}) {
  let offset = 0;
  const parts = mentions.map((mention) => {
    const prefix = text.slice(offset, mention.start);
    offset = mention.end;
    return (
      <span key={mention.start}>
        {prefix}
        <span
          role="button"
          tabIndex={0}
          className="reference-link"
          onPointerEnter={(e) =>
            open(mention, e.currentTarget.getBoundingClientRect(), false)
          }
          onPointerLeave={leave}
          onClick={(e) => {
            if (window.getSelection()?.isCollapsed !== false)
              open(mention, e.currentTarget.getBoundingClientRect(), true);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              open(mention, e.currentTarget.getBoundingClientRect(), true);
            }
          }}
        >
          {text.slice(mention.start, mention.end)}
        </span>
      </span>
    );
  });
  return (
    <>
      {parts}
      {text.slice(offset)}
    </>
  );
}
