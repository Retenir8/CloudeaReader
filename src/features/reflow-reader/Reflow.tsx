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
import type { SearchHit } from "../reading-tools/search";
import type { Translation } from "../reading-tools/TranslationDialog";
export interface Block {
  id: string;
  pageIndex: number;
  text: string;
  rect: { x: number; y: number; w: number; h: number };
  kind: string;
  confidence: number;
}
export type FlowPosition = { page: number; block: string; offset: number };
type FlowPage = {
  page: number;
  blocks: Block[];
  mentions: Mention[];
  status: string;
};

export function Reflow({
  id,
  page,
  pages,
  jump,
  onPage,
  original,
  initialY,
  resume,
  exitRef,
  ready,
  indexMessage,
  onReference,
  leaveReference,
  font,
  setFont,
  findHits,
  currentFind,
  translations,
  translateBlock,
}: {
  id: string;
  page: number;
  pages: number;
  jump: (n: number) => void;
  onPage: (n: number) => void;
  original: (b?: Block) => void;
  initialY: number;
  resume?: FlowPosition;
  exitRef: Ref<() => void>;
  ready: boolean;
  indexMessage: string;
  onReference: ReferenceTrigger;
  leaveReference: () => void;
  font: number;
  setFont: (size: number) => void;
  findHits: SearchHit[];
  currentFind?: SearchHit;
  translations?: Translation[];
  translateBlock: (block: Block) => void;
}) {
  const section = useRef<HTMLElement>(null),
    sentinel = useRef<HTMLDivElement>(null),
    entry = useRef({ page: resume?.page ?? page, y: initialY, resume }),
    positioned = useRef(false);
  const [loaded, setLoaded] = useState<FlowPage[]>([]);
  const [loading, setLoading] = useState(entry.current.page);
  const [lineHeight, setLineHeight] = useState(1.65);
  useEffect(() => {
    if (!ready) return;
    let live = true;
    const params = { id, page: loading - 1 };
    void Promise.all([
      invoke<Block[]>("get_document_blocks", params),
      invoke<Mention[]>("get_reference_mentions", params).catch(() => []),
    ])
      .then(([blocks, mentions]) => {
        if (!live) return;
        const uncertain = blocks.some((block) => block.confidence < 0.55);
        const status = uncertain
          ? "本页文字映射或版面不可靠，请查看原版"
          : blocks.length
            ? ""
            : "本页缺少可重排文本，请查看原版";
        setLoaded((previous) => [
          ...previous,
          {
            page: loading,
            blocks: uncertain ? [] : blocks,
            mentions,
            status,
          },
        ]);
      })
      .catch((e) => {
        if (live)
          setLoaded((previous) => [
            ...previous,
            {
              page: loading,
              blocks: [],
              mentions: [],
              status: errorMessage(e),
            },
          ]);
      });
    return () => {
      live = false;
    };
  }, [id, loading, ready]);
  useEffect(() => {
    const first = loaded[0];
    const scroller = section.current;
    if (positioned.current || !first || !scroller) return;
    positioned.current = true;
    const { y, resume } = entry.current;
    if (!resume && y < 0.04) return;
    const target =
      resume?.block ?? first.blocks.find((b) => b.rect.y + b.rect.h >= y)?.id;
    if (!target) return;
    const el = scroller.querySelector(`[data-block="${CSS.escape(target)}"]`);
    if (el)
      scroller.scrollTop +=
        el.getBoundingClientRect().top -
        (scroller.parentElement?.getBoundingClientRect().top ?? 0) -
        (resume?.offset ?? 116);
  }, [loaded]);
  useEffect(() => {
    const end = sentinel.current;
    if (!end || loaded.at(-1)?.page !== loading || loading >= pages) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setLoading(loading + 1);
      },
      { root: section.current, rootMargin: "0px 0px 320px" },
    );
    observer.observe(end);
    return () => observer.disconnect();
  }, [loaded, loading, pages]);
  function reportPage() {
    const top =
      section.current?.parentElement?.getBoundingClientRect().top ?? 0;
    const current = [
      ...(section.current?.querySelectorAll<HTMLElement>("[data-flow-page]") ??
        []),
    ].find((item) => item.getBoundingClientRect().bottom > top + 116);
    if (current && +current.dataset.flowPage! !== page)
      onPage(+current.dataset.flowPage!);
  }
  function returnAtSelection() {
    const top =
      section.current?.parentElement?.getBoundingClientRect().top ?? 0;
    const visible = Array.from(
      section.current?.querySelectorAll<HTMLElement>(
        "[data-block], [data-flow-empty]",
      ) ?? [],
    ).find((e) => e.getBoundingClientRect().bottom >= top + 110);
    original(
      loaded
        .flatMap((entry) => entry.blocks)
        .find((b) => b.id === visible?.dataset.block),
    );
  }
  useImperativeHandle(exitRef, () => returnAtSelection);
  return (
    <section className="reflow" ref={section} onScroll={reportPage}>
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
            {[...new Set([15, 17, 19, 22, 24, 26, font])]
              .sort((a, b) => a - b)
              .map((n) => (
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
            {[1.45, 1.65, 1.85, 2].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <button onClick={returnAtSelection}>查看原版</button>
      </div>
      <article style={{ fontSize: font, lineHeight }}>
        {!loaded.length && (
          <p role="status">{indexMessage || "正在载入页面…"}</p>
        )}
        {loaded.map((entry) => (
          <section
            className="flow-page"
            data-flow-page={entry.page}
            key={entry.page}
          >
            {entry.status && (
              <p role="status" data-flow-empty>
                第 {entry.page} 页 · {entry.status}
              </p>
            )}
            {entry.blocks.map((b) => {
              const translated = translations?.find(
                (record) =>
                  record.anchor.blockId === b.id &&
                  record.anchor.startOffset === 0 &&
                  record.anchor.endOffset === Array.from(b.text).length,
              );
              return (
                <div
                  key={b.id}
                  data-block={b.id}
                  data-page={b.pageIndex}
                  className={"ir-" + b.kind}
                >
                  <p data-reflow-text>
                    <References
                      text={b.text}
                      searchRanges={findHits.filter(
                        (hit) => hit.anchor?.blockId === b.id,
                      )}
                      currentFind={currentFind}
                      mentions={entry.mentions.filter(
                        (m) => m.blockId === b.id,
                      )}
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
                  {translated ? (
                    <p
                      className="bilingual-translation"
                      lang={translated.language === "zh" ? "zh-CN" : "en"}
                    >
                      {translated.edited ?? translated.translation}
                    </p>
                  ) : (
                    translations &&
                    (b.kind === "paragraph" || b.kind === "heading") && (
                      <button
                        className="quiet bilingual-missing"
                        onClick={() => translateBlock(b)}
                      >
                        翻译本段
                      </button>
                    )
                  )}
                </div>
              );
            })}
          </section>
        ))}
        <div ref={sentinel} aria-hidden="true" />
      </article>
    </section>
  );
}

function References({
  text,
  mentions,
  open,
  leave,
  searchRanges,
  currentFind,
}: {
  text: string;
  mentions: Mention[];
  open: ReferenceTrigger;
  leave: () => void;
  searchRanges: SearchHit[];
  currentFind?: SearchHit;
}) {
  const positions = [0];
  if (searchRanges.length)
    for (const scalar of text)
      positions.push(positions.at(-1)! + scalar.length);
  function renderText(from: number, to: number) {
    let cursor = from;
    const nodes = searchRanges.flatMap((hit) => {
      if (!hit.anchor) return [];
      const start = Math.max(cursor, positions[hit.anchor.startOffset]);
      const end = Math.min(to, positions[hit.anchor.endOffset]);
      if (!(start < end)) return [];
      const prefix = text.slice(cursor, start);
      cursor = end;
      return [
        prefix,
        <mark
          className={hit === currentFind ? "find-match current" : "find-match"}
          key={start}
        >
          {text.slice(start, end)}
        </mark>,
      ];
    });
    return [...nodes, text.slice(cursor, to)];
  }
  let offset = 0;
  const parts = mentions.map((mention) => {
    const prefix = renderText(offset, mention.start);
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
          onFocus={(e) =>
            open(
              mention,
              e.currentTarget.getBoundingClientRect(),
              false,
              e.currentTarget,
            )
          }
          onBlur={leave}
          onClick={(e) => {
            if (window.getSelection()?.isCollapsed !== false)
              open(
                mention,
                e.currentTarget.getBoundingClientRect(),
                true,
                e.currentTarget,
              );
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              open(
                mention,
                e.currentTarget.getBoundingClientRect(),
                true,
                e.currentTarget,
              );
            }
          }}
        >
          {renderText(mention.start, mention.end)}
        </span>
      </span>
    );
  });
  return (
    <>
      {parts}
      {renderText(offset, text.length)}
    </>
  );
}
