import { useCallback, useEffect, useRef, useState } from "react";
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  startImport,
  type Paper,
  type Choice,
  type Source,
  type Sidebar,
  type Placement,
} from "../../features/library/api";
import {
  CollectionDialog,
  CollectionSidebar,
  PlacementEditor,
  type Edit,
} from "../../features/library/Organization";
import { ReaderWorkspace, type ReaderTab } from "../Reader/Workspace";
import { LibraryHits } from "../../features/reading-tools/LibraryHits";
import { WordBook } from "../../features/reading-tools/WordBook";
import type { Anchor } from "../../features/reading-tools/anchors";
import {
  searchCoverageText,
  startSearch,
  type SearchCoverage,
  type SearchField,
  type SearchIndexEvent,
  type SearchLibraryPage,
} from "../../features/reading-tools/search";
import { Settings } from "../../features/settings/Settings";
import {
  defaultShortcuts,
  matchesShortcut,
  type Shortcuts,
} from "../../features/settings/shortcuts";
import { Activation } from "../../features/security/SecuritySettings";
import { Statistics } from "../../features/statistics/Statistics";
import { errorMessage } from "../../services/ipc";

type Modal = Edit | { view: "import" } | { view: "delete"; paper: Paper };
type PageView = "library" | "words" | "statistics" | "settings" | "activation";
type PendingImport = { source: Source; placement?: Placement };
const empty: Sidebar = {
  folders: [],
  tags: [],
  total: 0,
  unfiled: 0,
  collapsed: [],
};
const limit = 60;

export function Bookshelf({ diagnostics }: { diagnostics?: () => void }) {
  const native = isTauri();
  const [shortcuts, setShortcuts] = useState(defaultShortcuts);
  const [sidebar, setSidebar] = useState(empty);
  const [data, setData] = useState<SearchLibraryPage>({ papers: [], total: 0 });
  const [scope, setScope] = useState("all");
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [field, setField] = useState<SearchField>("all");
  const [coverage, setCoverage] = useState<SearchCoverage>();
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const indexTask = useRef<Promise<string> | null>(null);
  const [indexing, setIndexing] = useState("");
  const [sort, setSort] = useState("recent");
  const [offset, setOffset] = useState(0);
  const [version, refresh] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [modal, setModal] = useState<Modal | null>(null);
  const [view, setView] = useState<PageView>("library");
  const heading = useRef<HTMLHeadingElement>(null);
  const [opened, setOpened] = useState<Paper | null>(null);
  const [tabs, setTabs] = useState<ReaderTab[]>([]);
  const lastOpened = useRef<string | undefined>(undefined);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const [task, setTask] = useState<string | null>(null);
  const [retry, setRetry] = useState<PendingImport | null>(null);
  const [link, setLink] = useState("");
  const [keep, setKeep] = useState(true);
  const [placement, setPlacement] = useState<Placement>({
    folderId: null,
    tagIds: [],
  });
  const busy = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const currentFolder = sidebar.folders.find((folder) => folder.id === scope);
  const reload = useCallback(() => refresh((n) => n + 1), []);
  useEffect(() => {
    if (!native) return;
    void invoke<Shortcuts>("get_shortcuts")
      .then(setShortcuts)
      .catch(() => {});
  }, [native]);
  useEffect(() => {
    if (view !== "library") heading.current?.focus({ preventScroll: true });
  }, [view]);

  useEffect(() => {
    if (!native) return;
    let active = true;
    void invoke<Sidebar>("library_sidebar", { scope })
      .then((data) => {
        if (active) setSidebar(data);
      })
      .catch((error) => {
        if (active) setError(errorMessage(error));
      });
    return () => {
      active = false;
    };
  }, [native, scope, version]);
  useEffect(() => {
    if (!native || opened || view !== "library") return;
    let active = true;
    let cancel: (() => void) | undefined;
    const term = search.trim();
    setSearching(!!term);
    setSearchError("");
    const timeout = setTimeout(
      () => {
        const args = { folderId: scope, tagIds };
        const request = term
          ? startSearch<SearchLibraryPage>("search_library", {
              query: { ...args, query: term, field, sort, offset },
            })
          : undefined;
        cancel = request?.cancel;
        if (!request)
          void invoke<SearchCoverage>("get_index_status", { filter: args })
            .then((status) => {
              if (active) setCoverage(status);
            })
            .catch(() => {});
        void (
          request?.result ??
          invoke<SearchLibraryPage>("query_library", {
            query: { scope, tagIds, search: "", sort, offset },
          })
        )
          .then((next) => {
            if (!active) return;
            if (offset > 0 && offset >= next.total)
              setOffset(
                Math.max(0, Math.floor((next.total - 1) / limit) * limit),
              );
            else setData(next);
            if (next.coverage) setCoverage(next.coverage);
            setLoaded(true);
          })
          .catch((error) => {
            if (active) {
              if (term) {
                setData({ papers: [], total: 0 });
                setSearchError(errorMessage(error));
              } else setError(errorMessage(error));
            }
          })
          .finally(() => {
            if (active) setSearching(false);
          });
      },
      term ? 200 : 0,
    );
    return () => {
      active = false;
      clearTimeout(timeout);
      cancel?.();
    };
  }, [
    native,
    opened,
    view,
    scope,
    tagIds,
    search,
    field,
    sort,
    offset,
    version,
  ]);
  useEffect(() => {
    if (modal && !dialog.current?.open) dialog.current?.showModal();
    else if (!modal) dialog.current?.close();
  }, [modal]);

  const importOne = useCallback(
    async ({ source, placement }: PendingImport) => {
      if (busy.current) return;
      busy.current = true;
      setWorking(true);
      setError("");
      setMessage("准备导入…");
      setRetry(null);
      setModal(null);
      let ended = false;
      const finish = () => {
        ended = true;
        busy.current = false;
        setWorking(false);
        setTask(null);
      };
      const fail = (e: unknown) => {
        finish();
        setMessage("");
        setError(errorMessage(e));
        setRetry({ source, placement });
      };
      try {
        const id = await startImport(
          source,
          (event) => {
            if (event.type === "progress") {
              setMessage(event.stage);
              return;
            }
            if (event.type === "failed") {
              fail(event.error);
              return;
            }
            finish();
            setMessage(event.duplicate ? "该文献已在书架中" : "已加入书架");
            reload();
          },
          placement,
        );
        if (!ended) setTask(id);
      } catch (e) {
        fail(e);
      }
    },
    [reload],
  );
  const showImport = useCallback(() => {
    setPlacement({ folderId: currentFolder?.id ?? null, tagIds: [] });
    setModal({ view: "import" });
  }, [currentFolder?.id]);
  useEffect(() => {
    if (!native || opened || view !== "library") return;
    const registered = listen<{ Ok?: Choice; Err?: string }>(
      "library-drop",
      (e) => {
        if (e.payload.Err) {
          setError(e.payload.Err);
          return;
        }
        if (e.payload.Ok)
          void importOne({
            source: { type: "local", token: e.payload.Ok.token, target: null },
            placement: { folderId: currentFolder?.id ?? null, tagIds: [] },
          });
      },
    );
    return () => {
      void registered.then((off) => off());
    };
  }, [native, opened, view, currentFolder?.id, importOne]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        !opened &&
        !e.repeat &&
        matchesShortcut(e, shortcuts.import) &&
        !busy.current
      ) {
        e.preventDefault();
        setView("library");
        showImport();
      } else if (
        !opened &&
        view === "library" &&
        !modal &&
        matchesShortcut(e, "Ctrl+KeyK")
      ) {
        e.preventDefault();
        searchInput.current?.focus();
        searchInput.current?.select();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [opened, view, modal, showImport, shortcuts.import]);

  async function stopIndex() {
    const running = indexTask.current;
    if (running)
      await running
        .then((taskId) => invoke("cancel_storage_check", { taskId }))
        .catch(() => {});
  }

  function indexLibrary() {
    if (indexTask.current) return;
    setIndexing("正在建立全文索引…");
    const events = new Channel<SearchIndexEvent>();
    events.onmessage = (event) => {
      if (event.type === "progress") {
        setIndexing(`${event.stage} · 已处理 ${event.processed} 篇`);
      } else {
        indexTask.current = null;
        setIndexing("");
        setMessage(
          event.type === "failed"
            ? event.error.message
            : `${event.processed - event.failed} 篇索引已更新${event.failed ? `，${event.failed} 篇解析失败` : ""}`,
        );
        reload();
      }
    };
    const task = invoke<string>("start_search_index", {
      filter: { folderId: scope, tagIds },
      events,
    });
    indexTask.current = task;
    void task.catch((e) => {
      indexTask.current = null;
      setIndexing("");
      setMessage(errorMessage(e));
    });
  }

  async function pick(target: string | null) {
    try {
      const pdf = await invoke<Choice | null>("choose_pdf");
      if (pdf)
        await importOne({
          source: { type: "local", token: pdf.token, target },
          placement: target ? undefined : placement,
        });
    } catch (e) {
      setError(errorMessage(e));
      setModal(null);
    }
  }
  function changeScope(id: string) {
    setScope(id);
    setOffset(0);
  }
  function toggleTag(id: string) {
    setTagIds((tags) =>
      tags.includes(id) ? tags.filter((tag) => tag !== id) : [...tags, id],
    );
    setOffset(0);
  }
  async function collapse(id: string) {
    const collapsed = sidebar.collapsed.includes(id)
      ? sidebar.collapsed.filter((f) => f !== id)
      : [...sidebar.collapsed, id];
    setSidebar((prev) => ({ ...prev, collapsed }));
    try {
      await invoke("set_collapsed_folders", { ids: collapsed });
    } catch (e) {
      setError(errorMessage(e));
      reload();
    }
  }
  async function deletePaper(paper: Paper) {
    try {
      await invoke("delete_document", { id: paper.id, keep });
      setTabs((old) => old.filter((tab) => tab.paper.id !== paper.id));
      setModal(null);
      setSelected((ids) => ids.filter((id) => id !== paper.id));
      reload();
    } catch (e) {
      setModal(null);
      setError(errorMessage(e));
    }
  }
  function openReader(paper: Paper, anchor?: Anchor) {
    setTabs((old) => {
      const existing = old.find((tab) => tab.paper.id === paper.id);
      if (existing)
        return anchor
          ? old.map((tab) =>
              tab === existing
                ? { ...tab, anchor, view: { ...tab.view, point: undefined } }
                : tab,
            )
          : old;
      return [...old, { paper, anchor, view: {} }];
    });
    lastOpened.current = paper.id;
    setOpened(paper);
  }
  function focusReader(id: string) {
    const target = tabs.find((tab) => tab.paper.id === id);
    if (target) {
      lastOpened.current = id;
      setOpened(target.paper);
    }
  }
  function closeReader(id: string, next?: string) {
    const remaining = tabs.filter((tab) => tab.paper.id !== id);
    setTabs(remaining);
    if (opened?.id === id || next) {
      const nextTab =
        remaining.find((tab) => tab.paper.id === next) ?? remaining[0];
      lastOpened.current = nextTab?.paper.id;
      setOpened(nextTab?.paper ?? null);
      if (!nextTab) reload();
    }
  }
  async function openById(id: string, anchor?: Anchor) {
    try {
      await stopIndex();
      const paper = await invoke<Paper>("get_document", {
        id,
      });
      if (!paper.bytes) throw new Error("原文已不在书架");
      setModal(null);
      openReader(paper, anchor);
    } catch (e) {
      setModal(null);
      setError(errorMessage(e));
    }
  }
  if (opened)
    return (
      <ReaderWorkspace
        tabs={tabs}
        focused={opened.id}
        select={focusReader}
        add={openReader}
        remove={closeReader}
        shortcuts={shortcuts}
        back={() => {
          setOpened(null);
          setView("library");
          reload();
        }}
      />
    );
  const title =
    currentFolder?.name ?? (scope === "unfiled" ? "未归档" : "全部文献");
  const filtered = scope !== "all" || tagIds.length > 0 || !!search.trim();
  return (
    <main className="shelf editorial">
      <header className="shelf-header">
        <strong className="shelf-brand">
          <span aria-hidden="true" className="brand-mark" />
          CloudeaReader
        </strong>
        <nav className="shelf-nav" aria-label="应用导航">
          <button
            className={"quiet" + (view === "library" ? " nav-current" : "")}
            aria-current={view === "library" ? "page" : undefined}
            onClick={() => {
              if (view === "library") changeScope("all");
              setView("library");
            }}
          >
            文献库
          </button>
          <button
            className={"quiet" + (view === "words" ? " nav-current" : "")}
            aria-current={view === "words" ? "page" : undefined}
            disabled={!native}
            onClick={() => setView("words")}
          >
            生词本
          </button>
          <button
            className={"quiet" + (view === "statistics" ? " nav-current" : "")}
            aria-current={view === "statistics" ? "page" : undefined}
            disabled={!native}
            onClick={() => setView("statistics")}
          >
            阅读记录
          </button>
        </nav>
        <button
          className={
            "quiet" +
            (view === "settings" || view === "activation" ? " nav-current" : "")
          }
          aria-current={
            view === "settings" || view === "activation" ? "page" : undefined
          }
          onClick={() => setView("settings")}
        >
          设置
        </button>
      </header>
      {view === "activation" && <Activation back={() => setView("settings")} />}
      {view !== "library" && view !== "activation" && (
        <section
          className={"secondary-page view-" + view}
          aria-labelledby="section-title"
        >
          <h1 id="section-title" tabIndex={-1} ref={heading}>
            {
              { words: "生词与术语", statistics: "阅读记录", settings: "设置" }[
                view
              ]
            }
          </h1>
          {error && <p role="status">{error}</p>}
          {view === "words" && (
            <WordBook
              open={(anchor) => void openById(anchor.documentId, anchor)}
            />
          )}
          {view === "statistics" && (
            <Statistics open={(id) => void openById(id)} />
          )}
          {view === "settings" && (
            <Settings
              native={native}
              activate={() => setView("activation")}
              diagnostics={diagnostics}
              shortcuts={shortcuts}
              changeShortcuts={setShortcuts}
            />
          )}
        </section>
      )}
      {view === "library" && (
        <div className="shelf-content">
          <div className="shelf-title">
            <h1>我的文献</h1>
            {tabs.length > 0 && (
              <button
                className="quiet shelf-resume-reader"
                onClick={() =>
                  focusReader(
                    tabs.find((tab) => tab.paper.id === lastOpened.current)
                      ?.paper.id ?? tabs[0].paper.id,
                  )
                }
              >
                返回阅读标签
              </button>
            )}
            <button
              className="primary"
              disabled={!native || working}
              onClick={showImport}
            >
              ＋ 导入文献
            </button>
          </div>
          <div className="library-layout">
            <CollectionSidebar
              sidebar={sidebar}
              scope={scope}
              tagIds={tagIds}
              changeScope={changeScope}
              toggleTag={toggleTag}
              edit={setModal}
              disabled={!native || !loaded}
              collapse={(id) => void collapse(id)}
            />
            <section className="library-main" aria-label="文献列表">
              <div className="filters">
                <input
                  aria-label="搜索文献"
                  ref={searchInput}
                  type="search"
                  placeholder="搜索题录、正文或批注"
                  maxLength={200}
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setOffset(0);
                  }}
                />
                <select
                  aria-label="搜索范围"
                  value={field}
                  onChange={(e) => {
                    setField(e.target.value as SearchField);
                    setOffset(0);
                  }}
                >
                  <option value="all">全部字段</option>
                  <option value="metadata">题录</option>
                  <option value="body">正文</option>
                  <option value="note">批注</option>
                </select>
                <select
                  aria-label="排序"
                  value={sort}
                  onChange={(e) => {
                    setSort(e.target.value);
                    setOffset(0);
                  }}
                >
                  <option value="recent">最近导入</option>
                  <option value="oldest">最早导入</option>
                  <option value="title">标题顺序</option>
                </select>
              </div>
              {coverage && (
                <div className="library-index-status">
                  <span>{searchCoverageText(coverage)}</span>
                  {(indexing || !!coverage.pending) && (
                    <button
                      className="quiet"
                      onClick={indexing ? () => void stopIndex() : indexLibrary}
                    >
                      {indexing ? "取消索引" : "建立全文索引"}
                    </button>
                  )}
                </div>
              )}
              {indexing && (
                <p className="library-index-status" role="status">
                  {indexing}
                </p>
              )}
              <div className="library-caption">
                <h2>
                  {title} <small>{data.total}</small>
                </h2>
                {!!selected.length && (
                  <div className="actions">
                    <button
                      onClick={() =>
                        setModal({ view: "organize", ids: selected })
                      }
                    >
                      整理 {selected.length} 篇
                    </button>
                    <button className="quiet" onClick={() => setSelected([])}>
                      清除选择
                    </button>
                  </div>
                )}
              </div>
              {(message || error) && (
                <div role="status" className="notice">
                  {error || message}{" "}
                  {task && (
                    <button
                      onClick={() =>
                        void invoke("cancel_storage_check", {
                          taskId: task,
                        }).catch((e) => setError(errorMessage(e)))
                      }
                    >
                      取消
                    </button>
                  )}
                  {retry && (
                    <button
                      disabled={working}
                      onClick={() => void importOne(retry)}
                    >
                      重试导入
                    </button>
                  )}
                  {error && !loaded && (
                    <button
                      onClick={() => {
                        setError("");
                        reload();
                      }}
                    >
                      重新打开资料库
                    </button>
                  )}
                </div>
              )}
              {searching ? (
                <p className="library-index-status" role="status">
                  正在检索…
                </p>
              ) : !data.papers.length ? (
                <section className="empty">
                  <h2>
                    {error && !loaded
                      ? "资料库暂不可用"
                      : native && !loaded
                        ? "正在打开本地资料库"
                        : searchError
                          ? "检索失败"
                          : filtered &&
                              search.trim() &&
                              coverage &&
                              (coverage.pending ||
                                coverage.partial ||
                                coverage.noText) &&
                              (field === "all" || field === "body")
                            ? "已索引文献中暂无匹配"
                            : filtered
                              ? "没有匹配的文献"
                              : "书架是空的"}
                  </h2>
                  <p>
                    {searchError ||
                      (filtered
                        ? "调整搜索或筛选，也可以向当前目录导入。"
                        : "拖入 PDF，或通过 arXiv、DOI 导入。")}
                  </p>
                </section>
              ) : (
                <div className="papers">
                  {data.papers.map((paper) => (
                    <article className="paper-row" key={paper.id}>
                      <input
                        type="checkbox"
                        aria-label={`选择 ${paper.title}`}
                        checked={selected.includes(paper.id)}
                        disabled={
                          selected.length >= 240 && !selected.includes(paper.id)
                        }
                        onChange={(e) =>
                          setSelected(
                            e.target.checked
                              ? [...selected, paper.id]
                              : selected.filter((id) => id !== paper.id),
                          )
                        }
                      />
                      <div aria-hidden="true" className="paper-cover">
                        <i />
                        <i />
                        <i />
                        <small>
                          {paper.identifier?.startsWith("arXiv:")
                            ? "arXiv"
                            : "PDF"}
                        </small>
                      </div>
                      <div className="paper-metadata">
                        <h2>{paper.title}</h2>
                        <p>
                          {[
                            paper.authors,
                            paper.year,
                            sidebar.folders.find((f) => f.id === paper.folderId)
                              ?.name,
                          ]
                            .filter(Boolean)
                            .join(" · ") ||
                            paper.identifier ||
                            "本地 PDF"}
                        </p>
                        {paper.progress != null && (
                          <progress
                            className="paper-progress"
                            aria-label="阅读进度"
                            max={100}
                            value={paper.progress}
                          />
                        )}
                        {paper.warning && <small>{paper.warning}</small>}
                        {paper.htmlAvailable && (
                          <small className="html-source">arXiv HTML 可用</small>
                        )}
                        {!!paper.tags.length && (
                          <div className="paper-tags">
                            {paper.tags.map((name) => {
                              const tag = sidebar.tags.find(
                                (t) => t.name === name,
                              );
                              return tag ? (
                                <button
                                  key={name}
                                  className="tag"
                                  aria-pressed={tagIds.includes(tag.id)}
                                  onClick={() => toggleTag(tag.id)}
                                >
                                  {name}
                                </button>
                              ) : (
                                <span key={name}>{name}</span>
                              );
                            })}
                          </div>
                        )}
                        {!!data.hits?.[paper.id]?.length && (
                          <LibraryHits
                            key={search + ":" + field}
                            id={paper.id}
                            query={search.trim()}
                            field={field}
                            preview={data.hits[paper.id]}
                            open={(anchor) => void openById(paper.id, anchor)}
                          />
                        )}
                      </div>
                      <div className="paper-open">
                        {paper.difficulty != null && (
                          <span className="difficulty">
                            {paper.difficulty >= 60
                              ? "困难"
                              : paper.difficulty >= 32
                                ? "中等"
                                : "易读"}
                          </span>
                        )}
                        {paper.progress != null && (
                          <small>{paper.progress}%</small>
                        )}
                        {paper.bytes != null ? (
                          <button
                            className="quiet"
                            onClick={() => void openById(paper.id)}
                          >
                            打开原文
                          </button>
                        ) : (
                          <>
                            <button
                              disabled={working}
                              onClick={() => void pick(paper.id)}
                            >
                              补充 PDF
                            </button>
                            {paper.identifier && (
                              <button
                                disabled={working}
                                onClick={() =>
                                  void importOne({
                                    source: {
                                      type: "remote",
                                      value: paper.identifier!,
                                    },
                                  })
                                }
                              >
                                重查全文
                              </button>
                            )}
                          </>
                        )}
                      </div>
                      <details className="paper-menu">
                        <summary aria-label={`更多操作 ${paper.title}`}>
                          ⋯
                        </summary>
                        <div>
                          <button
                            onClick={() =>
                              setModal({
                                view: "organize",
                                ids: [paper.id],
                                paper,
                              })
                            }
                          >
                            整理文献
                          </button>
                          <button
                            onClick={() => {
                              setKeep(true);
                              setModal({ view: "delete", paper });
                            }}
                          >
                            删除
                          </button>
                        </div>
                      </details>
                    </article>
                  ))}
                </div>
              )}
              {data.total > limit && (
                <nav className="library-pagination" aria-label="查找更多文献">
                  <button
                    disabled={!offset}
                    onClick={() => setOffset(offset - limit)}
                  >
                    上一页
                  </button>
                  <span>
                    {offset + 1}–{Math.min(offset + limit, data.total)} /{" "}
                    {data.total}
                  </span>
                  <button
                    disabled={offset + limit >= data.total}
                    onClick={() => setOffset(offset + limit)}
                  >
                    下一页
                  </button>
                </nav>
              )}
            </section>
          </div>
        </div>
      )}
      <dialog ref={dialog} onCancel={() => setModal(null)}>
        <div className="dialog-top">
          <h2>
            {modal &&
              {
                import: "导入文献",
                delete: "删除文献",
                folder: "文件夹",
                tag: "标签",
                organize: "整理文献",
              }[modal.view]}
          </h2>
          <button
            aria-label="关闭"
            className="quiet"
            onClick={() => setModal(null)}
          >
            关闭
          </button>
        </div>
        {modal?.view === "import" && (
          <>
            <div className="import-drop">
              <p>拖入 PDF 或选择本地文件</p>
              <button className="filepick" onClick={() => void pick(null)}>
                选择本地 PDF
              </button>
              <small>单份 PDF 最大 64 MiB</small>
            </div>
            <PlacementEditor
              sidebar={sidebar}
              value={placement}
              change={setPlacement}
            />
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void importOne({
                  source: { type: "remote", value: link },
                  placement,
                });
              }}
            >
              <label>
                arXiv 或 DOI
                <input
                  required
                  value={link}
                  onChange={(e) => setLink(e.target.value)}
                  placeholder="输入编号或链接"
                />
              </label>
              <button className="primary" disabled={!link.trim()}>
                联网导入
              </button>
            </form>
          </>
        )}
        {modal?.view === "delete" && (
          <>
            <p>从书架移除《{modal.paper.title}》及应用内保存的 PDF 副本？</p>
            <label>
              <input
                type="checkbox"
                checked={keep}
                onChange={(e) => setKeep(e.target.checked)}
              />{" "}
              保留生词与原句
            </label>
            <div className="actions">
              <button onClick={() => void deletePaper(modal.paper)}>
                确认删除
              </button>
            </div>
          </>
        )}
        {modal && ["folder", "tag", "organize"].includes(modal.view) && (
          <CollectionDialog
            modal={modal as Edit}
            sidebar={sidebar}
            scope={scope}
            saved={(removed) => {
              if (removed?.tag)
                setTagIds((ids) => ids.filter((id) => id !== removed.id));
              else if (removed?.id === scope)
                changeScope(removed.parent ?? "all");
              setModal(null);
              setError("");
              reload();
            }}
          />
        )}
      </dialog>
    </main>
  );
}
