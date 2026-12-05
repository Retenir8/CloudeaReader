import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { errorMessage } from "../../services/ipc";
import type { Capture, SelectedText } from "./anchors";

type Definition = { word: string; phonetic: string; definition: string };

export function SelectionTools({
  id,
  selected,
  close,
  ask,
}: {
  id: string;
  selected: Capture;
  close: () => void;
  ask?: (text: SelectedText) => void;
}) {
  const [result, setResult] = useState<Definition | null>();
  const [status, setStatus] = useState("");
  const [pending, setPending] = useState(false);
  const isWord = /^[^\p{L}]*[a-z][a-z'’\-]{0,79}[^\p{L}]*$/iu.test(
    selected.text.quote,
  );
  const top =
    selected.box.top > window.innerHeight * 0.6
      ? selected.box.top - 8
      : selected.box.bottom + 8;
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
      style={{
        left: Math.max(
          12,
          Math.min(selected.box.left, window.innerWidth - 342),
        ),
        top,
        transform:
          selected.box.top > window.innerHeight * 0.6
            ? "translateY(-100%)"
            : undefined,
      }}
      onPointerDown={(event) => {
        if (event.target instanceof HTMLButtonElement) event.preventDefault();
      }}
    >
      <div className="actions">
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
        {ask && <button onClick={() => ask(selected.text)}>问宠物</button>}
        <button aria-label="关闭划词工具" onClick={close}>
          ×
        </button>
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
    </aside>
  );
}
