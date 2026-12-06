import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { errorMessage } from "../../services/ipc";
import type { Capture, SelectedText } from "./anchors";
import { Palette } from "./AnnotationCards";
import type { Color } from "./annotations";

type Definition = { word: string; phonetic: string; definition: string };

export function SelectionTools({
  id,
  selected,
  pane,
  close,
  ask,
  highlight,
  annotate,
  previewVisual,
  translate,
}: {
  id: string;
  selected: Capture;
  pane?: DOMRect;
  close: () => void;
  ask?: (text: SelectedText) => void;
  highlight: (color: Color) => void;
  annotate: () => void;
  previewVisual?: { label: string; open: () => void };
  translate?: (text: SelectedText) => void;
}) {
  const [result, setResult] = useState<Definition | null>();
  const [status, setStatus] = useState("");
  const [pending, setPending] = useState(false);
  const [mode, setMode] = useState<"colors" | "more">();
  const isWord = /^[^\p{L}]*[a-z][a-z'’\-]{0,79}[^\p{L}]*$/iu.test(
    selected.text.quote,
  );
  const height = pane?.height ?? window.innerHeight;
  const width = pane?.width ?? window.innerWidth;
  const selectedTop = selected.box.top - (pane?.top ?? 0);
  const above = selectedTop > height * 0.6;
  const top = above
    ? selectedTop - 8
    : Math.min(selectedTop + selected.box.height + 8, height - 72);
  async function act(save: boolean) {
    setPending(true);
    setStatus("");
    try {
      if (save) {
        await invoke("bookmark_word", { id, selection: selected.text });
        setStatus("已收藏");
      } else {
        setResult(
          await invoke<Definition | null>("lookup_word", {
            text: selected.text.quote,
          }),
        );
      }
    } catch (e) {
      setStatus(errorMessage(e));
    } finally {
      setPending(false);
    }
  }
  return (
    <aside
      className="reading-popover selection-tools"
      aria-label="划词工具"
      style={{
        left: Math.max(
          12,
          Math.min(selected.box.left - (pane?.left ?? 0), width - 342),
        ),
        top,
        transform: above ? "translateY(-100%)" : undefined,
      }}
      onPointerDown={(event) => {
        if (event.target instanceof HTMLButtonElement) event.preventDefault();
      }}
    >
      <div className="actions selection-actions">
        <button
          aria-expanded={mode === "colors"}
          onClick={() => setMode(mode === "colors" ? undefined : "colors")}
        >
          高光
        </button>
        <button onClick={annotate}>批注</button>
        {ask && <button onClick={() => ask(selected.text)}>问金毛</button>}
        <button
          aria-label="更多划词操作"
          title="更多划词操作"
          className="selection-overflow"
          aria-expanded={mode === "more"}
          onClick={() => setMode(mode === "more" ? undefined : "more")}
        >
          <span className="sr-only">更多</span>
        </button>
      </div>
      {mode === "colors" && <Palette choose={highlight} />}
      {mode === "more" && (
        <>
          <div className="actions selection-more">
            {isWord && (
              <>
                <button disabled={pending} onClick={() => void act(false)}>
                  查词
                </button>
                <button disabled={pending} onClick={() => void act(true)}>
                  收藏
                </button>
              </>
            )}
            {previewVisual && (
              <button onClick={previewVisual.open}>
                {previewVisual.label}
              </button>
            )}
            <button aria-label="关闭划词工具" onClick={close}>
              关闭
            </button>
            {translate && (
              <button onClick={() => translate(selected.text)}>翻译</button>
            )}
          </div>
          {status && <div role="status">{status}</div>}
          {result === null && <p>本地词典无匹配词条</p>}
          {result && (
            <section>
              <strong>{result.word}</strong>
              {result.phonetic && <span> /{result.phonetic}/</span>}
              <p className="definition">{result.definition}</p>
            </section>
          )}
        </>
      )}
    </aside>
  );
}
