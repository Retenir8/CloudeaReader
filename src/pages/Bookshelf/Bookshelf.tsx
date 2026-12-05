import { useCallback, useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  filterPapers,
  startImport,
  type Paper,
  type Choice,
  type Source,
} from "../../features/library/api";
import { Preview } from "../Reader/Preview";
import { WordBook } from "../../features/reading-tools/WordBook";
import type { Anchor } from "../../features/reading-tools/anchors";
import { StoragePanel } from "../../StoragePanel";
import { ModelSettings } from "../../features/companion/ModelSettings";
import { SecuritySettings } from "../../features/security/SecuritySettings";
import { Statistics } from "../../features/statistics/Statistics";
import { errorMessage } from "../../services/ipc";

type Modal =
  | { view: "import" | "settings" | "words" | "statistics" }
  | { view: "edit" | "delete"; paper: Paper };

export function Bookshelf({ diagnostics }: { diagnostics?: () => void }) {
  const native = isTauri();
  const [papers, setPapers] = useState<Paper[]>([]),
    [loaded, setLoaded] = useState(false),
    [search, setSearch] = useState(""),
    [sort, setSort] = useState("recent"),
    [modal, setModal] = useState<Modal | null>(null),
    [opened, setOpened] = useState<Paper | null>(null);
  const [message, setMessage] = useState(""),
    [error, setError] = useState(""),
    [working, setWorking] = useState(false),
    [task, setTask] = useState<string | null>(null),
    [retry, setRetry] = useState<Source | null>(null);
  const [link, setLink] = useState(""),
    [tags, setTags] = useState(""),
    [keep, setKeep] = useState(true);
  const [initialAnchor, setInitialAnchor] = useState<Anchor>();
  const busy = useRef(false),
    dialog = useRef<HTMLDialogElement>(null);
  const refresh = useCallback(async () => {
    if (native) {
      setPapers(await invoke<Paper[]>("list_documents"));
      setLoaded(true);
    }
  }, [native]);
  useEffect(() => {
    refresh().catch((e) => setError(errorMessage(e)));
  }, [refresh]);
  useEffect(() => {
    if (modal && !dialog.current?.open) dialog.current?.showModal();
    else if (!modal) dialog.current?.close();
  }, [modal]);
  const importOne = useCallback(
    async (source: Source) => {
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
        setRetry(source);
      };
      try {
        const id = await startImport(source, (e) => {
          if (e.type === "progress") {
            setMessage(e.stage);
            return;
          }
          if (e.type === "failed") {
            fail(e.error);
            return;
          }
          finish();
          setMessage(e.duplicate ? "该文献已在书架中" : "已加入书架");
          void refresh().catch((e) => setError(errorMessage(e)));
        });
        if (!ended) setTask(id);
      } catch (e) {
        fail(e);
      }
    },
    [refresh],
  );
  useEffect(() => {
    if (!native) return;
    const registered = listen<{ Ok?: Choice; Err?: string }>(
      "library-drop",
      (e) => {
        if (e.payload.Err) {
          setError(e.payload.Err);
          return;
        }
        if (e.payload.Ok)
          void importOne({
            type: "local",
            token: e.payload.Ok.token,
            target: null,
          });
      },
    );
    return () => {
      void registered.then((off) => off());
    };
  }, [native, importOne]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === "o" &&
        !busy.current
      ) {
        e.preventDefault();
        setModal({ view: "import" });
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  async function pick(target: string | null) {
    try {
      const file = await invoke<Choice | null>("choose_pdf");
      if (file) await importOne({ type: "local", token: file.token, target });
    } catch (e) {
      setError(errorMessage(e));
      setModal(null);
    }
  }
  async function save() {
    try {
      if (modal?.view === "edit")
        await invoke("set_document_tags", {
          id: modal.paper.id,
          tags: tags
            .split(/[,，]/)
            .map((t) => t.trim())
            .filter(Boolean),
        });
      if (modal?.view === "delete")
        await invoke("delete_document", { id: modal.paper.id, keep });
      setModal(null);
      await refresh();
    } catch (e) {
      setModal(null);
      setError(errorMessage(e));
    }
  }
  if (opened)
    return (
      <Preview
        key={opened.id}
        paper={opened}
        initialAnchor={initialAnchor}
        back={() => {
          setOpened(null);
          setInitialAnchor(undefined);
        }}
      />
    );
  function openAnchor(anchor: Anchor) {
    const source = papers.find(
      (paper) => paper.id === anchor.documentId && paper.bytes !== null,
    );
    if (!source) {
      setModal(null);
      setError("生词的原文已不在书架");
      return;
    }
    setInitialAnchor(anchor);
    setModal(null);
    setOpened(source);
  }
  const visible = filterPapers(papers, search, sort);
  return (
    <main className="shelf">
      <header>
        <strong>CloudeaReader</strong>
        <nav className="actions">
          <button
            className="quiet"
            disabled={!native}
            onClick={() => setModal({ view: "words" })}
          >
            生词本
          </button>
          <button
            className="quiet"
            disabled={!native}
            onClick={() => setModal({ view: "statistics" })}
          >
            阅读记录
          </button>
          <button
            className="quiet"
            onClick={() => setModal({ view: "settings" })}
          >
            设置
          </button>
        </nav>
      </header>
      <div className="shelf-title">
        <div>
          <h1>我的文献</h1>
          <p>
            {loaded
              ? papers.length + " 篇文献"
              : native
                ? "正在打开本地资料库"
                : "桌面应用中可导入本地文献"}
          </p>
        </div>
        <button
          className="primary"
          disabled={!native || working}
          onClick={() => setModal({ view: "import" })}
        >
          ＋ 导入文献
        </button>
      </div>
      <div className="filters">
        <input
          aria-label="搜索文献"
          type="search"
          placeholder="搜索标题、作者、编号或标签"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          aria-label="排序"
          value={sort}
          onChange={(e) => setSort(e.target.value)}
        >
          <option value="recent">最近导入</option>
          <option value="oldest">最早导入</option>
          <option value="title">标题顺序</option>
        </select>
      </div>
      {(message || error) && (
        <div role="status" className="notice">
          {error || message}{" "}
          {task && (
            <button
              onClick={() =>
                invoke("cancel_storage_check", { taskId: task }).catch((e) =>
                  setError(errorMessage(e)),
                )
              }
            >
              取消
            </button>
          )}
          {retry && (
            <button disabled={working} onClick={() => importOne(retry)}>
              重试导入
            </button>
          )}
          {error && !loaded && (
            <button
              onClick={() =>
                refresh()
                  .then(() => setError(""))
                  .catch((e) => setError(errorMessage(e)))
              }
            >
              重新打开资料库
            </button>
          )}
        </div>
      )}
      {visible.length === 0 ? (
        <section className="empty">
          <div aria-hidden="true" className="book-shape">
            <i />
            <i />
            <i />
          </div>
          <h2>
            {search
              ? "没有匹配的文献"
              : error && !loaded
                ? "资料库暂不可用"
                : "书架是空的"}
          </h2>
          <p>
            {search
              ? "试试其他标题、作者或标签。"
              : "拖入一份 PDF，或通过 arXiv、DOI 导入。"}
          </p>
        </section>
      ) : (
        <section className="papers">
          {visible.map((p) => (
            <article key={p.id}>
              <h2>{p.title}</h2>
              <p>
                {[p.authors, p.pages && p.pages + " 页", p.identifier]
                  .filter(Boolean)
                  .join(" · ") || "本地 PDF"}
              </p>
              {p.warning && <p>{p.warning}</p>}
              {p.htmlAvailable && <p>arXiv 提供 HTML 版本</p>}
              {p.tags.length > 0 && (
                <p>
                  {p.tags.map((t) => (
                    <button
                      className="tag"
                      key={t}
                      onClick={() => setSearch(t)}
                    >
                      {t}
                    </button>
                  ))}
                </p>
              )}
              <div className="actions">
                {p.bytes !== null ? (
                  <button onClick={() => setOpened(p)}>打开原文</button>
                ) : (
                  <>
                    <button disabled={working} onClick={() => pick(p.id)}>
                      补充 PDF
                    </button>
                    {p.identifier && (
                      <button
                        disabled={working}
                        onClick={() =>
                          importOne({ type: "remote", value: p.identifier! })
                        }
                      >
                        重查全文
                      </button>
                    )}
                  </>
                )}
                <button
                  className="quiet"
                  onClick={() => {
                    setTags(p.tags.join(", "));
                    setModal({ view: "edit", paper: p });
                  }}
                >
                  编辑标签
                </button>
                <button
                  className="quiet"
                  onClick={() => {
                    setKeep(true);
                    setModal({ view: "delete", paper: p });
                  }}
                >
                  删除
                </button>
              </div>
            </article>
          ))}
        </section>
      )}
      <dialog ref={dialog} onCancel={() => setModal(null)}>
        <div className="dialog-top">
          <h2>
            {modal &&
              {
                import: "导入文献",
                edit: "编辑标签",
                delete: "删除文献",
                settings: "设置",
                words: "生词本",
                statistics: "阅读记录",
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
            <button className="filepick" onClick={() => pick(null)}>
              选择本地 PDF
            </button>
            <p>支持单份 64 MiB 以内的 PDF。</p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void importOne({ type: "remote", value: link });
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
        {modal?.view === "settings" && (
          <>
            <StoragePanel />
            <ModelSettings />
            <SecuritySettings />
            {diagnostics && <button onClick={diagnostics}>内核验证</button>}
          </>
        )}
        {modal?.view === "words" && <WordBook open={openAnchor} />}
        {modal?.view === "statistics" && <Statistics />}
        {modal?.view === "edit" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <label>
              标签（用逗号分隔）
              <input value={tags} onChange={(e) => setTags(e.target.value)} />
            </label>
            <button>保存标签</button>
          </form>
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
              <button onClick={save}>确认删除</button>
            </div>
          </>
        )}
      </dialog>
    </main>
  );
}
