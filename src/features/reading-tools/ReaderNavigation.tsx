import { useEffect, useRef, useState, type FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { errorMessage } from "../../services/ipc";
import {
  pdfOutline,
  type Bookmark,
  type ExtractedOutline,
  type Location,
  type OutlineItem,
} from "./navigation";

export type NavigationTab = "outline" | "bookmarks" | "history";
const labels: Record<NavigationTab, string> = {
  outline: "目录",
  bookmarks: "书签",
  history: "历史",
};

export function ReaderNavigation({
  document,
  pdf,
  tab,
  select,
  startBookmark,
  page,
  ready,
  indexMessage,
  entries,
  cursor,
  keepHistory,
  historyError,
  changeKeepHistory,
  close,
  outlineJump,
  bookmarkJump,
  historyJump,
  save,
}: {
  document: string;
  pdf: PDFDocumentProxy | null;
  tab: NavigationTab;
  select: (tab: NavigationTab) => void;
  startBookmark: number;
  page: number;
  ready: boolean;
  indexMessage: string;
  entries: Location[];
  cursor: number;
  keepHistory: boolean | undefined;
  historyError: string;
  changeKeepHistory: (keep: boolean) => void;
  close: () => void;
  outlineJump: (item: OutlineItem) => void;
  bookmarkJump: (item: Bookmark) => void;
  historyJump: (index: number) => void;
  save: (name: string) => Promise<Bookmark>;
}) {
  const [nativeOutline, setNativeOutline] = useState<OutlineItem[]>();
  const [extracted, setExtracted] = useState<OutlineItem[]>();
  const [bookmarks, setBookmarks] = useState<Bookmark[]>();
  const [editor, setEditor] = useState<{ name: string; id?: string }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const label = useRef<HTMLInputElement>(null);
  const seen = useRef(0);

  useEffect(() => {
    if (!pdf) return;
    let active = true;
    void pdfOutline(pdf)
      .catch(() => [])
      .then((items) => {
        if (active) setNativeOutline(items);
      });
    return () => {
      active = false;
    };
  }, [pdf]);

  useEffect(() => {
    if (!ready || !nativeOutline || nativeOutline.length) return;
    let active = true;
    void invoke<ExtractedOutline[]>("list_outline", { document })
      .then((items) => {
        if (active)
          setExtracted(
            items.map(({ title, level, anchor }) => ({
              title,
              level,
              anchor,
              pageIndex: anchor.pageIndex,
            })),
          );
      })
      .catch((error) => {
        if (active) setError(errorMessage(error));
      });
    return () => {
      active = false;
    };
  }, [document, nativeOutline, ready]);

  useEffect(() => {
    let active = true;
    void invoke<Bookmark[]>("list_bookmarks", { document })
      .then((items) => {
        if (active) setBookmarks(items);
      })
      .catch((error) => {
        if (active) setError(errorMessage(error));
      });
    return () => {
      active = false;
    };
  }, [document]);

  useEffect(() => {
    if (startBookmark > 0 && startBookmark !== seen.current) {
      seen.current = startBookmark;
      setEditor({ name: `第 ${page} 页` });
    }
  }, [startBookmark, page]);
  useEffect(() => {
    if (editor) label.current?.select();
  }, [!!editor]);

  async function apply(event: FormEvent) {
    event.preventDefault();
    if (!editor || !editor.name.trim()) return;
    setBusy(true);
    setError("");
    try {
      const value = editor.id
        ? await invoke<Bookmark>("update_bookmark", {
            document,
            id: editor.id,
            name: editor.name,
          })
        : await save(editor.name);
      setBookmarks((previous) =>
        [
          ...(previous ?? []).filter((item) => item.id !== value.id),
          value,
        ].sort(
          (a, b) =>
            a.position.pageIndex - b.position.pageIndex ||
            a.createdAt.localeCompare(b.createdAt),
        ),
      );
      setEditor(undefined);
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  async function remove(id: string) {
    setBusy(true);
    setError("");
    try {
      await invoke("delete_bookmark", { document, id });
      setBookmarks((old) => old?.filter((item) => item.id !== id));
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  const items = nativeOutline?.length ? nativeOutline : extracted;
  return (
    <section className="reader-navigation" aria-label="阅读导航">
      <header>
        <strong>阅读导航</strong>
        <button className="quiet" aria-label="关闭阅读导航" onClick={close}>
          ×
        </button>
      </header>
      <div className="reader-navigation-tabs" aria-label="导航范围">
        {(Object.keys(labels) as NavigationTab[]).map((key) => (
          <button
            key={key}
            className="quiet"
            aria-pressed={tab === key}
            onClick={() => select(key)}
          >
            {labels[key]}
          </button>
        ))}
      </div>
      {error && <p role="status">{error}</p>}
      {tab === "outline" && (
        <>
          {items?.length ? (
            <>
              {!nativeOutline?.length && <p>从正文标题识别</p>}
              <ul className="reader-navigation-list">
                {items.map((item, index) => (
                  <li
                    key={index}
                    style={{
                      paddingInlineStart: `${Math.min(4, item.level - 1) * 12}px`,
                    }}
                  >
                    <button
                      className="quiet navigation-row"
                      title={item.title}
                      onClick={() => outlineJump(item)}
                    >
                      <span>{item.title}</span>
                      <small>{item.pageIndex + 1}</small>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p role="status">
              {items
                ? "此文献没有可用目录"
                : nativeOutline && indexMessage
                  ? indexMessage
                  : "正在读取目录…"}
            </p>
          )}
        </>
      )}
      {tab === "bookmarks" && (
        <>
          <button
            className="quiet"
            onClick={() => setEditor({ name: `第 ${page} 页` })}
          >
            ＋ 添加书签
          </button>
          {editor && (
            <form
              className="navigation-bookmark-form"
              onSubmit={(event) => void apply(event)}
            >
              <input
                aria-label="书签名称"
                ref={label}
                value={editor.name}
                maxLength={120}
                onChange={(event) =>
                  setEditor({ ...editor, name: event.target.value })
                }
              />
              <div className="actions">
                <button
                  className="quiet"
                  type="button"
                  disabled={busy}
                  onClick={() => setEditor(undefined)}
                >
                  取消
                </button>
                <button
                  className="primary"
                  disabled={busy || !editor.name.trim()}
                >
                  保存书签
                </button>
              </div>
            </form>
          )}
          {bookmarks?.length ? (
            <ul className="reader-navigation-list">
              {bookmarks.map((item) => (
                <li className="navigation-bookmark" key={item.id}>
                  <button
                    className="quiet navigation-row"
                    disabled={!item.available}
                    title={item.name}
                    onClick={() => bookmarkJump(item)}
                  >
                    <span>{item.name}</span>
                    <small>{item.position.pageIndex + 1}</small>
                  </button>
                  {item.needsReview && (
                    <small>
                      {item.available
                        ? "锚点已变更，打开原页"
                        : "原文件版本已变更"}
                    </small>
                  )}
                  <div className="navigation-bookmark-actions">
                    <button
                      className="quiet"
                      aria-label={`重命名 ${item.name}`}
                      onClick={() =>
                        setEditor({ id: item.id, name: item.name })
                      }
                    >
                      重命名
                    </button>
                    <button
                      className="quiet"
                      aria-label={`删除书签 ${item.name}`}
                      disabled={busy}
                      onClick={() => void remove(item.id)}
                    >
                      删除
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p role="status">{bookmarks ? "暂无书签" : "正在读取书签…"}</p>
          )}
        </>
      )}
      {tab === "history" && (
        <>
          <label className="navigation-keep-history">
            <input
              type="checkbox"
              checked={keepHistory ?? false}
              disabled={keepHistory === undefined}
              onChange={(event) => changeKeepHistory(event.target.checked)}
            />
            保留跳转历史
          </label>
          {historyError && <p role="status">{historyError}</p>}
          {entries.length ? (
            <ol className="reader-navigation-list">
              {entries.map((item, index) => (
                <li key={index}>
                  <button
                    className="quiet navigation-row"
                    disabled={cursor === index || !item.point}
                    aria-current={cursor === index ? "location" : undefined}
                    onClick={() => historyJump(index)}
                  >
                    <span>{item.label}</span>
                    <small>
                      {cursor === index
                        ? "当前位置"
                        : new Date(item.at).toLocaleTimeString(undefined, {
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                    </small>
                  </button>
                </li>
              ))}
            </ol>
          ) : (
            <p>暂无跳转记录</p>
          )}
        </>
      )}
    </section>
  );
}
