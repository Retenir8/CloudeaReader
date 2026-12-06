import { useEffect, useRef, useState, type FormEvent } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { errorMessage } from "../../services/ipc";
import type { Anchor, SelectedText } from "./anchors";

type Scope = "selection" | "paragraph" | "section" | "document";
export type TranslationSource = {
  pageIndex: number;
  blockId?: string;
  selection?: SelectedText;
};
export type Translation = {
  key: string;
  anchor: Anchor;
  language: "zh" | "en";
  translation: string;
  edited: string | null;
};
type Review = {
  previewId: string | null;
  destination: string;
  model: string;
  system: string;
  scope: string;
  pageRange: [number, number];
  sourceCount: number;
  skipped: number;
  cacheGroup: string;
  blocked: string | null;
  cached: Translation[];
  prompts: string[];
};
type StreamEvent =
  | { type: "started"; total: number }
  | { type: "batch"; number: number; page: number }
  | { type: "delta"; text: string }
  | { type: "saved"; records: Translation[]; rejected: string[] }
  | { type: "completed"; failed: number }
  | { type: "cancelled" }
  | { type: "failed"; error: { message: string } };

export function TranslationDialog({
  sessionId,
  source,
  close,
  update,
  clear,
}: {
  sessionId: string;
  source: TranslationSource;
  close: () => void;
  update: (group: string, records: Translation[]) => void;
  clear: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [scope, setScope] = useState<Scope>(
    source.selection ? "selection" : "paragraph",
  );
  const [language, setLanguage] = useState<"zh" | "en">("zh");
  const [tier, setTier] = useState<"light" | "deep">("light");
  const [glossary, setGlossary] = useState("");
  const [review, setReview] = useState<Review>();
  const [results, setResults] = useState<Translation[]>([]);
  const [editing, setEditing] = useState<{ key: string; text: string }>();
  const [reading, setReading] = useState(false);
  const [running, setRunning] = useState(false);
  const [finished, setFinished] = useState(false);
  const [status, setStatus] = useState("");
  const [output, setOutput] = useState("");
  const active = useRef(false);
  const request = useRef<Promise<string> | null>(null);

  useEffect(() => {
    active.current = true;
    dialog.current?.showModal();
    return () => {
      active.current = false;
      void request.current
        ?.then((requestId) => invoke("cancel_ai", { sessionId, requestId }))
        .catch(() => {});
    };
  }, [sessionId]);

  async function prepare(event: FormEvent) {
    event.preventDefault();
    setStatus("");
    setReading(true);
    setOutput("");
    setEditing(undefined);
    try {
      const next = await invoke<Review>("preview_translation", {
        sessionId,
        request: {
          ...source,
          selection: scope === "selection" ? source.selection : undefined,
          scope,
          language,
          tier,
          glossary,
        },
      });
      if (!active.current) return;
      setResults(next.cached);
      setReview(next);
      setFinished(!next.previewId);
      if (next.cached.length) update(next.cacheGroup, next.cached);
      if (!next.previewId) setStatus(next.blocked ?? "已从本地缓存读取译文");
    } catch (error) {
      if (active.current) setStatus(errorMessage(error));
    } finally {
      if (active.current) setReading(false);
    }
  }

  function start() {
    if (!review?.previewId || request.current) return;
    setRunning(true);
    setFinished(false);
    setStatus("正在连接模型…");
    const events = new Channel<StreamEvent>();
    events.onmessage = (event) => {
      if (!active.current) return;
      switch (event.type) {
        case "started":
          setStatus(`已确认发送 ${event.total} 批原文`);
          break;
        case "batch":
          setStatus(
            `正在翻译第 ${event.number} / ${review.prompts.length} 批 · 第 ${event.page + 1} 页起`,
          );
          setOutput("");
          break;
        case "delta":
          setOutput((previous) => (previous + event.text).slice(-2500));
          break;
        case "saved":
          setResults((previous) => [...previous, ...event.records]);
          if (event.records.length) update(review.cacheGroup, event.records);
          if (event.rejected.length)
            setStatus(`${event.rejected.length} 段未通过原文保留校验`);
          break;
        default:
          request.current = null;
          setRunning(false);
          setFinished(true);
          setOutput("");
          setStatus(
            event.type === "failed"
              ? event.error.message
              : event.type === "cancelled"
                ? "翻译已停止，已缓存的译文仍可查看。"
                : event.failed
                  ? `完成，${event.failed} 段校验失败。`
                  : "翻译完成",
          );
      }
    };
    const task = invoke<string>("start_translation", {
      sessionId,
      previewId: review.previewId,
      events,
    });
    request.current = task;
    void task.catch((error) => {
      if (!active.current) return;
      request.current = null;
      setRunning(false);
      setFinished(true);
      setStatus(errorMessage(error));
    });
  }

  function stop() {
    setStatus("正在停止翻译…");
    void request.current
      ?.then((requestId) => invoke("cancel_ai", { sessionId, requestId }))
      .catch((error) => setStatus(errorMessage(error)));
  }
  async function saveEdit(event: FormEvent) {
    event.preventDefault();
    if (!editing || !review) return;
    try {
      await invoke("edit_cached_translation", { sessionId, ...editing });
      const changed = results.find((record) => record.key === editing.key);
      if (changed) {
        const edited = { ...changed, edited: editing.text.trim() };
        setResults((previous) =>
          previous.map((record) =>
            record.key === edited.key ? edited : record,
          ),
        );
        update(review.cacheGroup, [edited]);
      }
      setEditing(undefined);
    } catch (error) {
      setStatus(errorMessage(error));
    }
  }
  async function clearCache() {
    try {
      await invoke("clear_translation_cache", { sessionId });
      setReview(undefined);
      setResults([]);
      clear();
      setStatus("当前文献的译文缓存已清除");
    } catch (error) {
      setStatus(errorMessage(error));
    }
  }

  return (
    <dialog
      className="translation-dialog"
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        if (running) stop();
        else close();
      }}
    >
      <header>
        <h2>中英翻译</h2>
        <button
          className="quiet"
          aria-label="关闭翻译"
          onClick={running ? stop : close}
        >
          {running ? "停止" : "×"}
        </button>
      </header>
      {!review && (
        <form onSubmit={(event) => void prepare(event)}>
          <fieldset disabled={reading}>
            <label>
              翻译范围
              <select
                value={scope}
                onChange={(event) => setScope(event.target.value as Scope)}
              >
                {source.selection && (
                  <option value="selection">所选原文</option>
                )}
                <option value="paragraph">当前段落</option>
                <option value="section">当前章节</option>
                <option value="document">全文</option>
              </select>
            </label>
            <label>
              目标语言
              <select
                value={language}
                onChange={(event) =>
                  setLanguage(event.target.value as "zh" | "en")
                }
              >
                <option value="zh">简体中文</option>
                <option value="en">English</option>
              </select>
            </label>
            <label>
              模型
              <select
                value={tier}
                onChange={(event) =>
                  setTier(event.target.value as "light" | "deep")
                }
              >
                <option value="light">轻量模型</option>
                <option value="deep">深度模型</option>
              </select>
            </label>
            <label className="translation-glossary">
              术语表（可选）
              <textarea
                value={glossary}
                maxLength={600}
                rows={2}
                onChange={(event) => setGlossary(event.target.value)}
              />
            </label>
          </fieldset>
          <div className="actions">
            <button
              type="button"
              className="quiet"
              disabled={reading}
              onClick={() => void clearCache()}
            >
              清除当前文献译文缓存
            </button>
            <button className="primary" disabled={reading}>
              {reading ? "正在准备…" : "查看发送范围"}
            </button>
          </div>
        </form>
      )}
      {review && (
        <>
          <p>
            {review.scope} · 第 {review.pageRange[0] + 1}
            {review.pageRange[1] === review.pageRange[0]
              ? ""
              : `–${review.pageRange[1] + 1}`}{" "}
            页 · {review.sourceCount} 段
            {review.skipped
              ? ` · ${review.skipped} 段因文本置信度低已跳过`
              : ""}
          </p>
          {!!review.prompts.length && (
            <>
              <p className="translation-endpoint" title={review.destination}>
                {review.model} · {review.destination}
              </p>
              <details>
                <summary>系统提示</summary>
                <pre>{review.system}</pre>
              </details>
              {review.prompts.map((prompt, index) => (
                <details key={index}>
                  <summary>
                    第 {index + 1} / {review.prompts.length} 批实际发送内容
                  </summary>
                  <pre>{prompt}</pre>
                </details>
              ))}
              {!finished && (
                <div className="actions">
                  {running ? (
                    <button onClick={stop}>停止翻译</button>
                  ) : (
                    <>
                      <button
                        className="quiet"
                        onClick={() => setReview(undefined)}
                      >
                        返回范围
                      </button>
                      <button className="primary" onClick={start}>
                        确认并翻译
                      </button>
                    </>
                  )}
                </div>
              )}
            </>
          )}
          {running && !!output && (
            <details>
              <summary>接收中的输出</summary>
              <pre>{output}</pre>
            </details>
          )}
          {results.map((result) => (
            <section className="translation-result" key={result.key}>
              <small>
                第 {result.anchor.pageIndex + 1} 页 ·{" "}
                {result.edited ? "用户编辑" : "模型译文"}
              </small>
              <p>{result.edited ?? result.translation}</p>
              {editing?.key === result.key ? (
                <form onSubmit={(event) => void saveEdit(event)}>
                  <textarea
                    aria-label="修改译文"
                    rows={4}
                    value={editing.text}
                    onChange={(event) =>
                      setEditing({ ...editing, text: event.target.value })
                    }
                  />
                  <div className="actions">
                    <button
                      type="button"
                      className="quiet"
                      onClick={() => setEditing(undefined)}
                    >
                      取消
                    </button>
                    <button className="primary">保存修改</button>
                  </div>
                </form>
              ) : (
                <button
                  className="quiet"
                  disabled={running}
                  onClick={() =>
                    setEditing({
                      key: result.key,
                      text: result.edited ?? result.translation,
                    })
                  }
                >
                  编辑译文
                </button>
              )}
            </section>
          ))}
          {finished && (
            <button className="quiet" onClick={() => setReview(undefined)}>
              调整范围或重试
            </button>
          )}
        </>
      )}
      {status && <p role="status">{status}</p>}
    </dialog>
  );
}
