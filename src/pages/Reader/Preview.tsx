import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  getDocument,
  GlobalWorkerOptions,
  type PDFDocumentProxy,
} from "pdfjs-dist";
import worker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { errorMessage } from "../../services/ipc";
import type { Paper } from "../../features/library/api";
GlobalWorkerOptions.workerSrc = worker;
export function Preview({ paper, back }: { paper: Paper; back: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null),
    [page, setPage] = useState(1),
    [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    let task: ReturnType<typeof getDocument> | undefined;
    async function open() {
      const bytes = new Uint8Array(paper.bytes ?? 0);
      for (let start = 0; start < bytes.length; start += 1048576) {
        if (!live) return;
        const count = Math.min(1048576, bytes.length - start);
        bytes.set(
          new Uint8Array(
            await invoke<ArrayBuffer>("read_pdf_range", {
              id: paper.id,
              start,
              count,
            }),
          ),
          start,
        );
      }
      if (!live) return;
      task = getDocument({
        data: bytes,
        useSystemFonts: true,
        enableXfa: false,
      });
      task.onPassword = () => {
        if (live) setError("此 PDF 需要密码，当前预览无法打开");
        void task?.destroy();
      };
      const pdf = await task.promise;
      if (live) setDoc(pdf);
    }
    open().catch((e) => {
      if (live) setError(errorMessage(e));
    });
    return () => {
      live = false;
      void task?.destroy();
    };
  }, [paper]);
  useEffect(() => {
    if (!doc) return;
    let live = true;
    let render:
      | ReturnType<Awaited<ReturnType<PDFDocumentProxy["getPage"]>>["render"]>
      | undefined;
    doc
      .getPage(page)
      .then((p) => {
        if (!live || !canvas.current) return;
        const size = p.getViewport({ scale: 1 });
        const viewport = p.getViewport({
          scale: Math.min(1.5, 1600 / size.width, 2000 / size.height),
        });
        canvas.current.width = viewport.width;
        canvas.current.height = viewport.height;
        render = p.render({ canvas: canvas.current, viewport });
        return render.promise;
      })
      .catch((e) => {
        if (live) setError(errorMessage(e));
      });
    return () => {
      live = false;
      render?.cancel();
    };
  }, [page, doc]);
  return (
    <main className="shelf">
      <header>
        <button onClick={back}>← 返回书架</button>
        <span>原版 PDF</span>
      </header>
      <h1>{paper.title}</h1>
      {error ? (
        <p role="alert">{error}</p>
      ) : (
        <>
          <nav className="actions">
            <button
              disabled={!doc || page === 1}
              onClick={() => setPage(page - 1)}
            >
              上一页
            </button>
            <span>{doc ? page + " / " + doc.numPages : "正在打开…"}</span>
            <button
              disabled={!doc || page === doc.numPages}
              onClick={() => setPage(page + 1)}
            >
              下一页
            </button>
          </nav>
          <canvas className="preview-page" ref={canvas} />
        </>
      )}
    </main>
  );
}
