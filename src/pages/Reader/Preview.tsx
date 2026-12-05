import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { PDFViewer } from "pdfjs-dist/web/pdf_viewer.mjs";
import { loadPaper } from "./load";
import { errorMessage } from "../../services/ipc";
import type { Paper } from "../../features/library/api";
import "pdfjs-dist/web/pdf_viewer.css";
import { Reflow, type Block } from "../../features/reflow-reader/Reflow";
type Theme = "paper" | "green" | "dark";
type Position = {
  pageIndex: number;
  top: number;
  left: number;
  zoom: string;
  theme: Theme;
};
export function Preview({ paper, back }: { paper: Paper; back: () => void }) {
  const [reflow, setReflow] = useState(false);
  const exitReflow = useRef<(() => void) | null>(null);
  function toggleReflow() {
    if (exitReflow.current) exitReflow.current();
    else setReflow(true);
  }
  function original(b?: Block) {
    setReflow(false);
    if (!b || !viewer.current || !host.current) return;
    viewer.current.currentPageNumber = b.pageIndex + 1;
    const element = host.current.querySelector<HTMLElement>(
      `[data-page-number="${b.pageIndex + 1}"]`,
    );
    if (element) {
      host.current.scrollTop +=
        element.getBoundingClientRect().top +
        b.rect.y * element.clientHeight -
        80;
    }
  }
  const host = useRef<HTMLDivElement>(null),
    viewer = useRef<PDFViewer | null>(null);
  const latest = useRef<Position | null>(null),
    themeRef = useRef<Theme>("paper");
  const [theme, setTheme] = useState<Theme>("paper"),
    [page, setPage] = useState(1),
    [pages, setPages] = useState(0),
    [error, setError] = useState(""),
    [bar, setBar] = useState(true),
    [menu, setMenu] = useState(false),
    [quote, setQuote] = useState("");
  const hide = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  function wake() {
    setBar(true);
    clearTimeout(hide.current);
    hide.current = setTimeout(() => setBar(false), 1800);
  }
  const changeTheme = (t: Theme) => {
    setTheme(t);
    themeRef.current = t;
    if (latest.current) latest.current.theme = t;
  };
  const fit = () => {
    if (viewer.current) viewer.current.currentScaleValue = "page-width";
  };
  const zoom = (factor: number) => {
    if (viewer.current)
      viewer.current.currentScale = Math.max(
        0.25,
        Math.min(4, viewer.current.currentScale * factor),
      );
  };
  const full = async () => {
    try {
      const w = getCurrentWindow();
      await w.setFullscreen(!(await w.isFullscreen()));
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  useEffect(() => {
    let live = true,
      ready = false;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let saving = Promise.resolve();
    const persist = () => {
      const p = latest.current;
      if (p) {
        const position = { ...p };
        saving = saving
          .then(() =>
            invoke<void>("save_reading_progress", { id: paper.id, position }),
          )
          .catch((e) => {
            if (live) setError(errorMessage(e));
          });
      }
    };
    const loading = loadPaper(paper, (s) => {
      if (live) setError(s);
    });
    loading.onPassword = () => {
      if (live) setError("此 PDF 需要密码，请导入已解锁副本");
      void loading.destroy();
    };
    async function open() {
      const [doc, previous, mod] = await Promise.all([
        loading.promise,
        invoke<Position | null>("get_reading_progress", { id: paper.id }),
        import("pdfjs-dist/web/pdf_viewer.mjs"),
      ]);
      if (!live || !host.current) return;
      const bus = new mod.EventBus();
      const options = {
        container: host.current,
        eventBus: bus,
        removePageBorders: true,
        annotationMode: 0,
        maxCanvasPixels: 8000000,
        abortSignal: abort.signal,
      };
      const v = new mod.PDFViewer(options);
      viewer.current = v;
      setPages(doc.numPages);
      bus.on("pagesinit", () => {
        v.currentScaleValue = previous?.zoom ?? "page-width";
        if (previous) {
          changeTheme(previous.theme);
          v.scrollPageIntoView({
            pageNumber: Math.min(doc.numPages, previous.pageIndex + 1),
            destArray: [
              null,
              { name: "XYZ" },
              previous.left,
              previous.top,
              null,
            ],
          });
        }
        ready = true;
      });
      bus.on("pagechanging", (e: { pageNumber: number }) =>
        setPage(e.pageNumber),
      );
      bus.on(
        "updateviewarea",
        (e: {
          location: { pageNumber: number; top: number; left: number };
        }) => {
          if (!ready || !live) return;
          latest.current = {
            pageIndex: e.location.pageNumber - 1,
            top: e.location.top,
            left: e.location.left,
            zoom: v.currentScaleValue,
            theme: themeRef.current,
          };
          clearTimeout(timer);
          timer = setTimeout(persist, 200);
        },
      );
      v.setDocument(doc);
    }
    void open().catch((e) => {
      if (live) setError(errorMessage(e));
    });
    return () => {
      live = false;
      clearTimeout(timer);
      clearTimeout(hide.current);
      persist();
      abort.abort();
      viewer.current?.cleanup();
      viewer.current = null;
      void loading.destroy();
    };
  }, [paper]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "F11") {
        e.preventDefault();
        void full();
      } else if (e.key === "Escape") {
        setMenu(false);
        void getCurrentWindow()
          .setFullscreen(false)
          .catch(() => {});
      } else if (e.ctrlKey || e.metaKey) {
        switch (e.key.toLowerCase()) {
          case "k":
            e.preventDefault();
            setMenu((m) => !m);
            break;
          case "r":
            if (e.shiftKey) {
              e.preventDefault();
              toggleReflow();
            }
            break;
          case "+":
          case "=":
            e.preventDefault();
            zoom(1.25);
            break;
          case "-":
            e.preventDefault();
            zoom(0.8);
            break;
          case "0":
            e.preventDefault();
            fit();
            break;
        }
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  return (
    <main
      className={"reading theme-" + theme}
      onPointerMove={wake}
      onFocus={wake}
      onPointerUp={() =>
        setQuote(window.getSelection()?.toString().trim().slice(0, 2000) ?? "")
      }
    >
      <div className="pdf-host" ref={host}>
        <div className="pdfViewer" />
      </div>
      {reflow && (
        <Reflow
          exitRef={exitReflow}
          id={paper.id}
          page={page}
          pages={pages}
          initialY={(() => {
            const el = host.current?.querySelector<HTMLElement>(
              `[data-page-number="${page}"]`,
            );
            return el
              ? Math.max(
                  0,
                  (80 - el.getBoundingClientRect().top) / el.clientHeight,
                )
              : 0;
          })()}
          original={original}
          jump={(n) => {
            if (viewer.current) viewer.current.currentPageNumber = n;
          }}
        />
      )}
      <header className={"reading-toolbar " + (bar || menu ? "shown" : "")}>
        <button onClick={back}>← 返回书架</button>
        <button disabled={!pages} onClick={toggleReflow}>
          {reflow ? "原版" : "重排"}
        </button>
        <span>{pages ? page + " / " + pages : "正在打开…"}</span>
        <button onClick={() => setMenu(!menu)}>阅读设置</button>
      </header>
      {menu && (
        <section className="reader-menu">
          <h2>{paper.title}</h2>
          <div className="actions">
            <button onClick={() => zoom(0.8)}>缩小</button>
            <button onClick={() => zoom(1.25)}>放大</button>
            <button onClick={fit}>适应宽度</button>
            <button onClick={full}>全屏</button>
            <label>
              跳页{" "}
              <input
                type="number"
                min="1"
                max={pages}
                value={page}
                onChange={(e) => {
                  if (
                    viewer.current &&
                    +e.target.value >= 1 &&
                    +e.target.value <= pages
                  )
                    viewer.current.currentPageNumber = +e.target.value;
                }}
              />
            </label>
            <label>
              主题{" "}
              <select
                value={theme}
                onChange={(e) => changeTheme(e.target.value as Theme)}
              >
                <option value="paper">浅色</option>
                <option value="green">护眼</option>
                <option value="dark">深色</option>
              </select>
            </label>
          </div>
        </section>
      )}
      {quote && (
        <output className="selection-count">
          已选 {Array.from(quote).length} 字符
        </output>
      )}
      {error && (
        <aside className="reader-error" role="alert">
          {error} <button onClick={back}>返回书架</button>
        </aside>
      )}
    </main>
  );
}
