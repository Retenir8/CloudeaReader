import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { errorMessage } from "../../services/ipc";
import type { Anchor, Rect } from "./anchors";
import { RegionImage } from "./references";

export type ReportFigureSelection = { pageIndex: number; region: Rect };
type Section = {
  section:
    | "problem"
    | "challenges"
    | "contributions"
    | "architecture"
    | "dataFlow"
    | "datasets"
    | "limitations";
  title: string;
  evidence: Anchor[];
};
type Notes = {
  summaries: Partial<Record<Section["section"], string>>;
  components: string[][];
  datasets: string[][];
  training: string;
  inference: string;
  figure: number | null;
};
type History = { id: string; createdAt: string };
type Draft = {
  id: string;
  title: string;
  prompt: string;
  firstPage: number;
  lastPage: number;
  coveredPages: number;
  figures: { label: string; anchor: Anchor; region: Rect | null }[];
  sections: Section[];
  notes: Notes;
};

function FlowSteps({ value }: { value: string }) {
  const steps = value
    .split(/\n|→/)
    .map((step) => step.trim())
    .filter(Boolean);
  if (!steps.length) return null;
  return (
    <ol className="report-flow-steps">
      {steps.slice(0, 16).map((step, index) => (
        <li key={index}>{step}</li>
      ))}
    </ol>
  );
}

function EditableTable({
  label,
  headers,
  rows,
  update,
}: {
  label: string;
  headers: string[];
  rows: string[][];
  update: (rows: string[][]) => void;
}) {
  return (
    <details className="report-table" open>
      <summary>{label}</summary>
      <div>
        <table>
          <thead>
            <tr>
              {headers.map((header) => (
                <th scope="col" key={header}>
                  {header}
                </th>
              ))}
              <th scope="col">操作</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {headers.map((header, col) => (
                  <td key={header}>
                    <input
                      aria-label={`第 ${rowIndex + 1} 行 ${header}`}
                      value={row[col] ?? ""}
                      maxLength={500}
                      onChange={(event) =>
                        update(
                          rows.map((old, index) =>
                            index === rowIndex
                              ? old.map((value, column) =>
                                  column === col ? event.target.value : value,
                                )
                              : old,
                          ),
                        )
                      }
                    />
                  </td>
                ))}
                <td>
                  <button
                    className="quiet"
                    aria-label={`删除第 ${rowIndex + 1} 行`}
                    onClick={() =>
                      update(rows.filter((_, index) => index !== rowIndex))
                    }
                  >
                    ×
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && <p>待记录。</p>}
      <button
        className="quiet"
        disabled={rows.length >= 24}
        onClick={() => update([...rows, headers.map(() => "")])}
      >
        添加{label}
      </button>
    </details>
  );
}

export function ReadingReport({
  title,
  total,
  ready,
  message,
  session,
  pdf,
  picture,
  visible,
  close,
  jump,
  onDirty,
}: {
  title: string;
  total: number;
  ready: boolean;
  message: string;
  session: string;
  pdf: PDFDocumentProxy | null;
  picture?: ReportFigureSelection;
  visible: boolean;
  close: () => void;
  jump: (anchor: Anchor, region?: Rect) => Promise<boolean>;
  onDirty: (dirty: boolean) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const scroll = useRef(0);
  const [first, setFirst] = useState(1);
  const [last, setLast] = useState(total);
  const [usePicture, setUsePicture] = useState(!!picture);
  const [shelf, setShelf] = useState<{ prompt: string; history: History[] }>();
  const [draft, setDraft] = useState<Draft>();
  const [history, setHistory] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [status, setStatus] = useState("");
  const [confirm, setConfirm] = useState<(() => void) | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    const panel = dialog.current;
    if (!panel) return;
    if (visible) {
      if (!panel.open) panel.showModal();
      panel.scrollTop = scroll.current;
    } else if (panel.open) {
      panel.close();
    }
  }, [visible]);
  useEffect(() => {
    let live = true;
    void invoke<typeof shelf>("list_reading_report_drafts", {
      sessionId: session,
    })
      .then((result) => {
        if (live) setShelf(result);
      })
      .catch((error) => {
        if (live) setStatus(errorMessage(error));
      });
    return () => {
      live = false;
    };
  }, [session]);

  function edited(next: boolean) {
    setDirty(next);
    onDirty(next);
  }
  function protect(action: () => void) {
    if (dirty) setConfirm(() => action);
    else action();
  }
  function change(update: Partial<Notes>) {
    setDraft((old) =>
      old ? { ...old, notes: { ...old.notes, ...update } } : old,
    );
    edited(true);
    setStatus("");
  }
  async function refresh() {
    setShelf(
      await invoke<typeof shelf>("list_reading_report_drafts", {
        sessionId: session,
      }),
    );
  }
  async function open(id?: string) {
    setBusy(true);
    setStatus("");
    try {
      const loaded = id
        ? await invoke<Draft>("get_reading_report_draft", {
            sessionId: session,
            id,
          })
        : await invoke<Draft>("create_reading_report_draft", {
            sessionId: session,
            first,
            last,
            picture: usePicture ? picture : undefined,
          });
      setDraft(loaded);
      edited(false);
      setHistory(false);
      if (!id) await refresh();
    } catch (error) {
      setStatus(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (!draft) return;
    setBusy(true);
    try {
      await invoke("save_reading_report_notes", {
        sessionId: session,
        id: draft.id,
        notes: draft.notes,
      });
      edited(false);
      setStatus("草稿已保存");
    } catch (error) {
      setStatus(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (!draft) return;
    setBusy(true);
    try {
      await invoke("delete_reading_report_draft", {
        sessionId: session,
        id: draft.id,
      });
      setDraft(undefined);
      setDeleting(false);
      edited(false);
      await refresh();
      setStatus("草稿已删除");
    } catch (error) {
      setStatus(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  async function source(anchor: Anchor, region?: Rect) {
    scroll.current = dialog.current?.scrollTop ?? 0;
    if (!(await jump(anchor, region)))
      setStatus("这条证据已无法定位，请在原版查看");
  }
  const validRange =
    Number.isInteger(first) &&
    Number.isInteger(last) &&
    first >= 1 &&
    last >= first &&
    last <= total;
  const figure =
    draft && draft.notes.figure !== null
      ? draft.figures[draft.notes.figure]
      : undefined;
  return (
    <dialog
      className="reading-report-dialog"
      ref={dialog}
      aria-label="单篇论文精读报告"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) protect(close);
      }}
    >
      <header>
        <div>
          <h2>单篇论文精读报告</h2>
          <p>{title}</p>
        </div>
        <div className="actions">
          <button
            className="quiet"
            disabled={busy}
            aria-expanded={history}
            onClick={() => setHistory(!history)}
          >
            报告历史
          </button>
          <button
            className="quiet"
            disabled={busy}
            aria-label="关闭精读报告"
            onClick={() => protect(close)}
          >
            ×
          </button>
        </div>
      </header>
      <fieldset disabled={busy} className="report-body">
        {history && (
          <section aria-label="报告历史" className="report-history">
            {shelf?.history.length ? (
              <ul>
                {shelf.history.map(({ id, createdAt }) => (
                  <li key={id}>
                    <button
                      className="quiet"
                      onClick={() => protect(() => void open(id))}
                    >
                      草稿 · {new Date(createdAt).toLocaleString()}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p>暂无报告草稿。</p>
            )}
          </section>
        )}
        {!draft ? (
          <section>
            <div className="report-range actions">
              <label>
                开始页
                <input
                  type="number"
                  aria-label="报告开始页"
                  min={1}
                  max={total}
                  value={first}
                  onChange={(event) => setFirst(Number(event.target.value))}
                />
              </label>
              <label>
                结束页
                <input
                  type="number"
                  aria-label="报告结束页"
                  min={1}
                  max={total}
                  value={last}
                  onChange={(event) => setLast(Number(event.target.value))}
                />
              </label>
            </div>
            {picture && (
              <label>
                <input
                  type="checkbox"
                  checked={usePicture}
                  onChange={(event) => setUsePicture(event.target.checked)}
                />
                使用第 {picture.pageIndex + 1} 页已选的局部图像
              </label>
            )}
            {!ready && (
              <p role="status">{message || "正在准备本篇文献索引…"}</p>
            )}
            <div className="actions">
              <button
                className="primary"
                disabled={!validRange || !ready || !shelf}
                onClick={() => void open()}
              >
                整理原文证据
              </button>
              <button disabled title="按当前版本范围暂缓">
                AI 自动生成 · 暂缓
              </button>
            </div>
          </section>
        ) : (
          <>
            <div className="actions report-overview">
              <span>
                草稿 · 第 {draft.firstPage}–{draft.lastPage} 页 · 有文字证据{" "}
                {draft.coveredPages} 页
              </span>
              <button
                className="quiet"
                onClick={() =>
                  protect(() => {
                    setDraft(undefined);
                    edited(false);
                    setStatus("");
                    setDeleting(false);
                  })
                }
              >
                新建草稿
              </button>
            </div>
            <section className="report-figure" aria-label="架构图证据">
              <label>
                架构图
                <select
                  aria-label="架构图"
                  value={draft.notes.figure ?? ""}
                  onChange={(event) =>
                    change({
                      figure:
                        event.target.value === ""
                          ? null
                          : Number(event.target.value),
                    })
                  }
                >
                  <option value="">待选择</option>
                  {draft.figures.map((item, index) => (
                    <option key={index} value={index}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
              {figure ? (
                <>
                  {pdf && figure.region && (
                    <RegionImage
                      key={draft.notes.figure}
                      pdf={pdf}
                      pageIndex={figure.anchor.pageIndex}
                      region={figure.region}
                    />
                  )}
                  <button
                    className="quiet"
                    onClick={() =>
                      void source(figure.anchor, figure.region ?? undefined)
                    }
                  >
                    查看架构图原文 · 第 {figure.anchor.pageIndex + 1} 页
                  </button>
                </>
              ) : (
                <p>未选择架构图。可通过金毛的图表预览选定原版区域。</p>
              )}
            </section>
            {draft.sections.map(({ section, title: heading, evidence }) => (
              <section
                className="report-section"
                key={section}
                aria-label={heading}
              >
                <h3>{heading}</h3>
                <div>
                  <textarea
                    aria-label={`${heading}笔记`}
                    rows={2}
                    maxLength={5000}
                    placeholder="待记录"
                    value={draft.notes.summaries[section] ?? ""}
                    onChange={(event) =>
                      change({
                        summaries: {
                          ...draft.notes.summaries,
                          [section]: event.target.value,
                        },
                      })
                    }
                  />
                  {section === "architecture" && (
                    <EditableTable
                      label="组件"
                      headers={["组件", "输入", "输出", "作用"]}
                      rows={draft.notes.components}
                      update={(components) => change({ components })}
                    />
                  )}
                  {section === "dataFlow" && (
                    <div className="report-flow">
                      <label>
                        训练
                        <textarea
                          aria-label="训练数据流"
                          rows={2}
                          maxLength={5000}
                          value={draft.notes.training}
                          onChange={(event) =>
                            change({ training: event.target.value })
                          }
                          placeholder="待记录训练阶段的步骤"
                        />
                      </label>
                      <label>
                        推理
                        <textarea
                          aria-label="推理数据流"
                          rows={2}
                          maxLength={5000}
                          value={draft.notes.inference}
                          onChange={(event) =>
                            change({ inference: event.target.value })
                          }
                          placeholder="待记录推理阶段的步骤"
                        />
                      </label>
                    </div>
                  )}
                  {section === "dataFlow" && (
                    <div className="report-flow" aria-label="数据流步骤">
                      <FlowSteps value={draft.notes.training} />
                      <FlowSteps value={draft.notes.inference} />
                    </div>
                  )}
                  {section === "datasets" && (
                    <EditableTable
                      label="数据集"
                      headers={["数据集", "规模", "划分", "预处理", "指标"]}
                      rows={draft.notes.datasets}
                      update={(datasets) => change({ datasets })}
                    />
                  )}
                  {evidence.length ? (
                    <details className="report-evidence">
                      <summary>原文证据 · {evidence.length} 条</summary>
                      <ul>
                        {evidence.map((anchor) => (
                          <li key={anchor.blockId}>
                            <blockquote>{anchor.quote}</blockquote>
                            <button
                              className="quiet"
                              onClick={() => void source(anchor)}
                            >
                              定位原文 · 第 {anchor.pageIndex + 1} 页
                            </button>
                          </li>
                        ))}
                      </ul>
                    </details>
                  ) : (
                    <p>当前范围没有可匹配的原文摘录。</p>
                  )}
                </div>
              </section>
            ))}
            <footer className="actions">
              <button
                className="primary"
                disabled={!dirty}
                onClick={() => void save()}
              >
                保存草稿
              </button>
              <button className="quiet" onClick={() => setDeleting(true)}>
                删除草稿
              </button>
            </footer>
          </>
        )}
        <details className="report-prompt" open={!draft}>
          <summary>精读原始提示词</summary>
          <blockquote>{draft?.prompt ?? shelf?.prompt}</blockquote>
        </details>
      </fieldset>
      {status && <p role="status">{status}</p>}
      {confirm && (
        <aside className="report-decision" role="alert">
          <p>草稿有尚未保存的编辑。</p>
          <div className="actions">
            <button onClick={() => setConfirm(null)}>继续编辑</button>
            <button
              onClick={() => {
                setConfirm(null);
                edited(false);
                confirm();
              }}
            >
              放弃编辑
            </button>
          </div>
        </aside>
      )}
      {deleting && (
        <aside className="report-decision" role="alert">
          <p>删除这份精读草稿？</p>
          <div className="actions">
            <button disabled={busy} onClick={() => void remove()}>
              确认删除
            </button>
            <button onClick={() => setDeleting(false)}>取消</button>
          </div>
        </aside>
      )}
    </dialog>
  );
}
