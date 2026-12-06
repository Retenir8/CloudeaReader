import { useEffect, useEffectEvent, useState, type RefObject } from "react";
import type { EventBus } from "pdfjs-dist/web/pdf_viewer.mjs";
import { errorMessage } from "../../services/ipc";
import type { FindDraft } from "./navigation";
import {
  startSearch,
  type SearchDocumentResults,
  type SearchHit,
} from "./search";

type Counts = { current: number; total: number };
type Options = { caseSensitive: boolean; entireWord: boolean };
type FindUpdate = { matchesCount: Counts; state?: number; rawQuery?: string };
const empty = { current: 0, total: 0 };

export function dispatchPdfFind(
  bus: EventBus,
  query: string,
  options: Options,
  again?: "next" | "previous",
) {
  bus.dispatch("find", {
    source: bus,
    type: again ? "again" : "",
    query,
    ...options,
    highlightAll: !!query,
    findPrevious: again === "previous",
    matchDiacritics: false,
  });
}

export function DocumentFind({
  id,
  input,
  reflow,
  indexedPdf = false,
  bus,
  ready,
  close,
  showHits,
  visit,
  beforePdfVisit,
  active = true,
  draft,
  onDraft,
}: {
  id: string;
  input: RefObject<HTMLInputElement | null>;
  reflow: boolean;
  indexedPdf?: boolean;
  bus: EventBus | null;
  ready: boolean;
  close: () => void;
  showHits: (hits: SearchHit[]) => void;
  visit: (hit: SearchHit) => void;
  beforePdfVisit: (query: string) => void;
  active?: boolean;
  draft?: FindDraft;
  onDraft?: (draft: FindDraft) => void;
}) {
  const [query, setQuery] = useState(draft?.query ?? "");
  const [options, setOptions] = useState(
    draft?.options ?? {
      caseSensitive: false,
      entireWord: false,
    },
  );
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [selected, setSelected] = useState(0);
  const [counts, setCounts] = useState<Counts>(empty);
  const [notice, setNotice] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [paused, setPaused] = useState(!!draft?.open && !!draft.query);
  const term = query.trim();
  const useIndex = reflow || indexedPdf;
  const showResults = useEffectEvent((values: SearchHit[]) => {
    showHits(values);
    if (active && values[0]) visit(values[0]);
  });
  const canSearch = useEffectEvent(() => active);
  const beforeFirstResult = useEffectEvent(beforePdfVisit);
  const remember = useEffectEvent(() =>
    onDraft?.({ open: true, query, options }),
  );
  useEffect(() => {
    remember();
  }, [query, options]);

  const focusWhenOpened = useEffectEvent(() => {
    if (active) input.current?.focus({ preventScroll: true });
  });
  useEffect(() => {
    focusWhenOpened();
  }, [input]);

  useEffect(() => {
    if (!bus || useIndex) return;
    const update = (event: FindUpdate) => {
      if (event.rawQuery !== undefined && event.rawQuery !== term) return;
      setCounts(event.matchesCount);
      setWaiting(event.state === 3);
      setNotice("");
    };
    bus.on("updatefindmatchescount", update);
    bus.on("updatefindcontrolstate", update);
    return () => {
      bus.off("updatefindmatchescount", update);
      bus.off("updatefindcontrolstate", update);
    };
  }, [bus, useIndex, term]);

  useEffect(() => {
    if (!bus || useIndex) return;
    return () => {
      dispatchPdfFind(bus, "", { caseSensitive: false, entireWord: false });
      bus.dispatch("findbarclose", { source: bus });
    };
  }, [bus, useIndex]);

  useEffect(() => {
    if (paused || !canSearch()) return;
    setNotice("");
    setCounts(empty);
    setHits([]);
    showResults([]);
    setSelected(0);
    setWaiting(!!term && (!useIndex || ready));
    if (!useIndex) {
      if (bus) {
        if (term) beforeFirstResult(term);
        dispatchPdfFind(bus, term, options);
      }
      return;
    }
    if (!term || !ready) return;
    let live = true;
    let cancel: (() => void) | undefined;
    const timer = setTimeout(() => {
      const request = startSearch<SearchDocumentResults>("search_document", {
        id,
        query: term,
        options,
      });
      cancel = request.cancel;
      void request.result
        .then(({ hits, coverage, truncated }) => {
          if (!live) return;
          setHits(hits);
          setNotice(
            truncated
              ? "显示前 500 项，请缩小关键词范围。"
              : coverage.pending
                ? "全文索引尚未完成，可切到原版查找。"
                : coverage.partial || coverage.noText
                  ? "部分页面缺少可靠文本层。"
                  : "",
          );
          showResults(hits);
        })
        .catch((error) => {
          if (live) setNotice(errorMessage(error));
        })
        .finally(() => {
          if (live) setWaiting(false);
        });
    }, 200);
    return () => {
      live = false;
      clearTimeout(timer);
      cancel?.();
    };
  }, [bus, id, options, paused, ready, term, useIndex]);

  const total = useIndex ? hits.length : counts.total;
  const current = useIndex ? hits.length && selected + 1 : counts.current;
  function move(previous: boolean) {
    if (!active || !term) return;
    if (paused) {
      setPaused(false);
      return;
    }
    if (useIndex && hits.length) {
      const next = (selected + (previous ? -1 : 1) + hits.length) % hits.length;
      setSelected(next);
      visit(hits[next]);
    } else if (!useIndex && bus) {
      beforePdfVisit(term);
      dispatchPdfFind(bus, term, options, previous ? "previous" : "next");
    }
  }

  return (
    <section
      className="document-find"
      aria-label="文内查找"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}
    >
      <div className="document-find-controls">
        <input
          type="search"
          ref={input}
          value={query}
          maxLength={200}
          placeholder="查找词语或短语"
          aria-label="查找正文"
          onChange={(event) => {
            setPaused(false);
            setQuery(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              move(event.shiftKey);
            }
          }}
        />
        <output aria-live="polite" className="find-count">
          {!term
            ? ""
            : paused
              ? "按 Enter 继续"
              : waiting
                ? "查找中…"
                : total
                  ? `${current} / ${total}`
                  : "无匹配"}
        </output>
        <button
          aria-label="上一个匹配"
          disabled={!total}
          onClick={() => move(true)}
        >
          ↑
        </button>
        <button
          aria-label="下一个匹配"
          disabled={!total}
          onClick={() => move(false)}
        >
          ↓
        </button>
        <button aria-label="关闭查找" onClick={close}>
          ×
        </button>
      </div>
      <div className="document-find-options">
        <label>
          <input
            type="checkbox"
            checked={options.entireWord}
            onChange={(event) =>
              setOptions({ ...options, entireWord: event.target.checked })
            }
          />
          整词
        </label>
        <label>
          <input
            type="checkbox"
            checked={options.caseSensitive}
            onChange={(event) =>
              setOptions({ ...options, caseSensitive: event.target.checked })
            }
          />
          区分大小写
        </label>
      </div>
      {(notice || (term && useIndex && !ready)) && (
        <p role="status">{notice || "正在建立全文索引，可切到原版查找。"}</p>
      )}
    </section>
  );
}
