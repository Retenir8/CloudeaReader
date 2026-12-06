import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { LibraryPage, Paper } from "../../features/library/api";
import type { Anchor } from "../../features/reading-tools/anchors";
import type { ReaderView } from "../../features/reading-tools/navigation";
import type { Shortcuts } from "../../features/settings/shortcuts";
import { errorMessage } from "../../services/ipc";
import { Preview } from "./Preview";

export type ReaderTab = { paper: Paper; anchor?: Anchor; view: ReaderView };

export function ReaderWorkspace({
  tabs,
  focused,
  select,
  add,
  remove,
  back,
  shortcuts,
}: {
  tabs: ReaderTab[];
  focused: string;
  select: (id: string) => void;
  add: (paper: Paper) => void;
  remove: (id: string, next?: string) => void;
  back: () => void;
  shortcuts: Shortcuts;
}) {
  const [compare, setCompare] = useState<[string, string]>();
  const [showTabs, setShowTabs] = useState(false);
  const [picker, setPicker] = useState<"open" | "compare">();
  const [status, setStatus] = useState("");
  const active = tabs.find((tab) => tab.paper.id === focused) ?? tabs[0];
  if (!active) return null;
  const pairs = compare?.map((id) => tabs.find((tab) => tab.paper.id === id));
  const split = !!pairs?.[0] && !!pairs[1];
  const displayed = split ? [pairs![0]!, pairs![1]!] : [active];
  function protect(ids: string[]) {
    if (!tabs.some((tab) => ids.includes(tab.paper.id) && tab.view.draft)) {
      setStatus("");
      return true;
    }
    setStatus("请先保存或取消即将隐藏的批注编辑。");
    return false;
  }
  function focus(id: string) {
    if (split && compare && !compare.includes(id)) {
      const replaced = compare[compare[1] === focused ? 1 : 0];
      if (!protect([replaced])) return;
      const kept = compare[0] === replaced ? compare[1] : compare[0];
      setCompare(compare[0] === replaced ? [id, kept] : [kept, id]);
    } else if (!split && id !== focused && !protect([focused])) return;
    select(id);
  }
  function choose(paper: Paper) {
    if (picker === "compare") {
      if (paper.id === focused) return;
      add(paper);
      setCompare([focused, paper.id]);
      select(focused);
    } else {
      const unmounted =
        split && compare
          ? [compare[compare[1] === focused ? 1 : 0]]
          : [focused];
      if (!protect(unmounted.filter((id) => id !== paper.id))) return;
      add(paper);
      if (split && compare && !compare.includes(paper.id))
        setCompare(
          compare[1] === focused
            ? [compare[0], paper.id]
            : [paper.id, compare[1]],
        );
    }
    setPicker(undefined);
  }
  function close(id: string) {
    if (!protect([id])) return;
    let next: string | undefined;
    if (compare?.includes(id)) {
      next = compare.find((tab) => tab !== id);
      setCompare(undefined);
    }
    remove(id, next);
  }
  function leaveCompare() {
    if (compare && protect(compare.filter((id) => id !== focused)))
      setCompare(undefined);
  }
  const strip = split || showTabs || tabs.length > 1;
  return (
    <div
      className={`reader-workspace editorial${strip ? " with-reader-tabs" : ""}${split ? " split-reader" : ""}`}
    >
      {strip && (
        <div className="reader-tabs-bar">
          <div className="reader-tabs" role="tablist" aria-label="已打开文献">
            {tabs.map((tab) => (
              <div className="reader-tab" key={tab.paper.id}>
                <button
                  role="tab"
                  aria-selected={tab.paper.id === focused}
                  className="quiet"
                  title={tab.paper.title}
                  onClick={() => focus(tab.paper.id)}
                >
                  {tab.paper.title}
                </button>
                <button
                  aria-label={`关闭标签 ${tab.paper.title}`}
                  className="quiet reader-tab-close"
                  onClick={() => close(tab.paper.id)}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
          <button
            className="quiet"
            aria-label="打开新文献标签"
            onClick={() => setPicker("open")}
          >
            ＋
          </button>
          <button
            className="quiet"
            onClick={split ? leaveCompare : () => setPicker("compare")}
          >
            {split ? "退出对照" : "对照阅读"}
          </button>
          {!split && tabs.length === 1 && (
            <button className="quiet" onClick={() => setShowTabs(false)}>
              隐藏标签
            </button>
          )}
        </div>
      )}
      <div className="reader-panes">
        {displayed.map((tab, index) => (
          <section
            className={`reader-pane${tab.paper.id === focused ? " reader-pane-focused" : ""}`}
            data-document={tab.paper.id}
            aria-label={
              split
                ? `${index === 0 ? "左侧" : "右侧"} · ${tab.paper.title}`
                : tab.paper.title
            }
            key={tab.paper.id}
            onPointerDownCapture={() => select(tab.paper.id)}
            onFocusCapture={() => select(tab.paper.id)}
          >
            <Preview
              paper={tab.paper}
              initialAnchor={tab.anchor}
              shortcuts={shortcuts}
              view={tab.view}
              active={tab.paper.id === focused}
              split={split}
              back={() => {
                if (protect(displayed.map((item) => item.paper.id))) back();
              }}
              workspace={() => setShowTabs(true)}
            />
          </section>
        ))}
      </div>
      {status && (
        <div role="status" className="reader-workspace-note">
          {status}
        </div>
      )}
      {picker && (
        <ReaderPicker
          exclude={picker === "compare" ? focused : undefined}
          close={() => setPicker(undefined)}
          choose={choose}
        />
      )}
    </div>
  );
}

function ReaderPicker({
  exclude,
  close,
  choose,
}: {
  exclude?: string;
  close: () => void;
  choose: (paper: Paper) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<LibraryPage>();
  const [error, setError] = useState("");
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(
      () => {
        void invoke<LibraryPage>("query_library", {
          query: {
            scope: "all",
            tagIds: [],
            search: query.trim(),
            sort: "recent",
            offset,
          },
        })
          .then((value) => {
            if (live) setPage(value);
          })
          .catch((error) => {
            if (live) setError(errorMessage(error));
          });
      },
      query ? 180 : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query, offset]);
  const papers = page?.papers.filter(
    (paper) => paper.id !== exclude && paper.bytes,
  );
  return (
    <dialog
      className="reader-picker"
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header>
        <h2>{exclude ? "选择对照文献" : "打开文献标签"}</h2>
        <button className="quiet" aria-label="关闭文献选择" onClick={close}>
          ×
        </button>
      </header>
      <input
        type="search"
        aria-label="查找要打开的文献"
        placeholder="搜索题录"
        maxLength={200}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setOffset(0);
        }}
      />
      {papers?.length ? (
        <ul>
          {papers.map((paper) => (
            <li key={paper.id}>
              <button className="quiet" onClick={() => choose(paper)}>
                {paper.title}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p role="status">
          {error || (page ? "暂无可打开的其他文献" : "正在读取文献…")}
        </p>
      )}
      {!!page && page.total > 60 && (
        <div className="actions">
          <button
            disabled={!offset}
            onClick={() => setOffset(Math.max(0, offset - 60))}
          >
            上一页
          </button>
          <button
            disabled={offset + 60 >= page.total}
            onClick={() => setOffset(offset + 60)}
          >
            下一页
          </button>
        </div>
      )}
    </dialog>
  );
}
