import { useEffect, useRef, useState } from "react";
import { getDocument, GlobalWorkerOptions, TextLayer } from "pdfjs-dist";
import worker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import "pdfjs-dist/web/pdf_viewer.css";
GlobalWorkerOptions.workerSrc = worker;
export function Sample() {
  const canvas = useRef<HTMLCanvasElement>(null),
    layer = useRef<HTMLDivElement>(null);
  const [error, setError] = useState(""),
    [quote, setQuote] = useState("");
  useEffect(() => {
    let alive = true;
    const task = getDocument({
      url: "/specimen.pdf",
      useSystemFonts: true,
    });
    async function render() {
      const doc = await task.promise;
      const page = await doc.getPage(1);
      if (!alive || !canvas.current || !layer.current) return;
      const viewport = page.getViewport({ scale: 1 });
      canvas.current.width = viewport.width;
      canvas.current.height = viewport.height;
      await page.render({ canvas: canvas.current, viewport }).promise;
      if (!alive) return;
      const content = await page.getTextContent();
      if (!alive || !layer.current) return;
      const textLayer = new TextLayer({
        textContentSource: content,
        container: layer.current,
        viewport,
      });
      await textLayer.render();
      if (!alive) return;
      // WebView2 may measure the hidden PDF.js canvas using a fallback font.
      // Align this horizontal specimen's selectable runs to PDF text widths.
      const runs = content.items.filter((item) => "str" in item);
      runs.forEach((run, index) => {
        const span = textLayer.textDivs[index];
        if (!span || !run.str || run.dir !== "ltr") return;
        span.style.setProperty("--scale-x", "1");
        const width = span.getBoundingClientRect().width;
        if (width > 0)
          span.style.setProperty(
            "--scale-x",
            String((run.width * viewport.scale) / width),
          );
      });
    }
    render().catch((e) => {
      if (alive) setError(String(e));
    });
    return () => {
      alive = false;
      void task.destroy();
    };
  }, []);
  return (
    <section>
      <h2>PDF 样本</h2>
      <p>拖选样本中的英文，检查文本层与页面是否对齐。</p>
      <div className="paper-scroll">
        <div
          className="paper"
          onPointerUp={() => setQuote(window.getSelection()?.toString() ?? "")}
        >
          <canvas ref={canvas} />
          <div ref={layer} className="textLayer" />
        </div>
      </div>
      <output>{error || (quote && "选区 · " + quote)}</output>
    </section>
  );
}
