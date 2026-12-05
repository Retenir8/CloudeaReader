import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { errorMessage } from "../../services/ipc";
export interface Block {
  id: string;
  pageIndex: number;
  text: string;
  rect: { x: number; y: number; w: number; h: number };
  kind: string;
  confidence: number;
}
type E =
  | { type: "progress"; stage: string }
  | { type: "ready" }
  | { type: "failed"; error: { message: string } };
export function Reflow({
  id,
  page,
  pages,
  jump,
  original,
  initialY,
  exitRef,
}: {
  id: string;
  page: number;
  pages: number;
  jump: (n: number) => void;
  original: (b?: Block) => void;
  initialY: number;
  exitRef: Ref<() => void>;
}) {
  const section = useRef<HTMLElement>(null),
    entry = useRef({ page, y: initialY });
  const [ready, setReady] = useState(false),
    [blocks, setBlocks] = useState<Block[]>([]),
    [status, setStatus] = useState("正在准备重排…"),
    [font, setFont] = useState(20);
  const [lineHeight, setLineHeight] = useState(1.7);
  useEffect(() => {
    let live = true,
      done = false;
    let task: string | undefined;
    const events = new Channel<E>();
    events.onmessage = (e) => {
      if (!live) return;
      if (e.type === "progress") setStatus(e.stage);
      else {
        done = true;
        if (e.type === "ready") {
          setReady(true);
          setStatus("");
        } else setStatus(e.error.message);
      }
    };
    void invoke<string>("start_parse", { id, events })
      .then((t) => {
        task = t;
        if (!live && !done) void invoke("cancel_storage_check", { taskId: t });
      })
      .catch((e) => {
        if (live) setStatus(errorMessage(e));
      });
    return () => {
      live = false;
      if (task && !done) void invoke("cancel_storage_check", { taskId: task });
    };
  }, [id]);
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
      {status && <p role="status">{status}</p>}
      <article style={{ fontSize: font, lineHeight }}>
        {blocks.map((b) => (
          <div key={b.id} data-block={b.id} className={"ir-" + b.kind}>
            <p>{b.text}</p>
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
