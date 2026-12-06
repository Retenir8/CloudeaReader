import { useState } from "react";
import type { Capture } from "./anchors";
import { colors, type Annotation, type Color } from "./annotations";

export function Palette({ choose }: { choose: (color: Color) => void }) {
  return (
    <div className="mark-palette" aria-label="高光颜色">
      {(Object.entries(colors) as [Color, string][]).map(([color, label]) => (
        <button
          key={color}
          title={label}
          aria-label={label + "高光"}
          data-color={color}
          onClick={() => choose(color)}
        >
          <i />
        </button>
      ))}
    </div>
  );
}

export type Editor =
  { record: Annotation; box: DOMRect } | { capture: Capture; box: DOMRect };
export function NoteEditor({
  source,
  pane,
  onDirty,
  busy,
  close,
  save,
}: {
  source: Editor;
  pane?: DOMRect;
  onDirty?: (dirty: boolean) => void;
  busy: boolean;
  close: () => void;
  save: (text: string) => Promise<boolean>;
}) {
  const original = "record" in source ? source.record.note : "";
  const [note, setNote] = useState(original);
  const [confirm, setConfirm] = useState(false);
  const text =
    "record" in source
      ? source.record.spans.map((s) => s.anchor.quote).join("\n")
      : (source.capture.spans?.map((s) => s.selection.quote).join("\n") ??
        source.capture.text.quote);
  function requestClose() {
    if (note !== original) setConfirm(true);
    else close();
  }
  return (
    <section
      className="reading-popover note-editor"
      aria-label="页边批注编辑"
      style={{
        top: Math.max(
          70,
          Math.min(
            source.box.top - (pane?.top ?? 0),
            (pane?.height ?? window.innerHeight) - 306,
          ),
        ),
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          requestClose();
        }
      }}
    >
      <header className="actions">
        <strong>页边批注</strong>
        <button aria-label="关闭批注编辑" onClick={requestClose}>
          ×
        </button>
      </header>
      <blockquote>{text}</blockquote>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (await save(note)) close();
        }}
      >
        <textarea
          autoFocus
          aria-label="批注内容"
          value={note}
          rows={4}
          maxLength={6000}
          onChange={(e) => {
            setNote(e.target.value);
            onDirty?.(e.target.value !== original);
          }}
        />
        <div className="actions">
          <button className="primary" disabled={busy || !note.trim()}>
            保存批注
          </button>
          <button type="button" onClick={requestClose}>
            取消
          </button>
        </div>
      </form>
      {confirm && (
        <div className="actions">
          <p>放弃未保存的批注？</p>
          <button onClick={close}>放弃修改</button>
          <button onClick={() => setConfirm(false)}>继续编辑</button>
        </div>
      )}
    </section>
  );
}

export function MarkCard({
  records,
  box,
  pane,
  close,
  edit,
  choose,
  remove,
  jump,
}: {
  records: Annotation[];
  box: DOMRect;
  pane?: DOMRect;
  close: () => void;
  edit: (record: Annotation) => void;
  choose: (record: Annotation, color: Color) => void;
  remove: (record: Annotation) => void;
  jump: (record: Annotation) => void;
}) {
  const [index, setIndex] = useState(0);
  const [changing, setChanging] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const record = records[index];
  return (
    <section
      className="reading-popover note-editor mark-card"
      aria-label="文献标记"
      style={{
        top: Math.max(
          70,
          Math.min(
            box.top - (pane?.top ?? 0),
            (pane?.height ?? window.innerHeight) - 300,
          ),
        ),
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          close();
        }
      }}
    >
      <header className="actions">
        <strong>{record.note ? "页边批注" : "文本高光"}</strong>
        <button aria-label="关闭文献标记" onClick={close}>
          ×
        </button>
      </header>
      {records.length > 1 && (
        <label>
          选择标记
          <select
            value={index}
            onChange={(e) => {
              setIndex(+e.target.value);
              setConfirm(false);
            }}
          >
            {records.map((value, i) => (
              <option key={value.id} value={i}>
                {value.note.slice(0, 30) ||
                  value.spans[0].anchor.quote.slice(0, 30)}
              </option>
            ))}
          </select>
        </label>
      )}
      <blockquote>
        {record.spans.map((s) => s.anchor.quote).join("\n")}
      </blockquote>
      {record.note && <p className="note-full">{record.note}</p>}
      <div className="actions">
        <button onClick={() => edit(record)}>
          {record.note ? "编辑批注" : "添加批注"}
        </button>
        <button onClick={() => setChanging(!changing)}>改色</button>
        <button onClick={() => jump(record)}>定位原文</button>
        <button onClick={() => setConfirm(!confirm)}>删除标记</button>
      </div>
      {changing && <Palette choose={(color) => choose(record, color)} />}
      {confirm && (
        <div className="actions">
          <button onClick={() => remove(record)}>确认删除标记</button>
          <button onClick={() => setConfirm(false)}>取消删除</button>
        </div>
      )}
    </section>
  );
}
