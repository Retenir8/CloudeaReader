import { Channel, invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { errorMessage } from "../../services/ipc";
import type { OcrPage } from "./OcrLayer";

type Resources = {
  engineVersion: string | null;
  english: boolean;
  bilingual: boolean;
  orientation: boolean;
};
type Language = "english" | "chineseEnglish";
type Event =
  | { type: "indexing"; message: string }
  | { type: "recognizing"; page: number; total: number; completed: number }
  | {
      type: "page";
      page: number;
      confidence: number | null;
      warning: string | null;
    }
  | { type: "finished"; success: number; skipped: number; failed: number }
  | { type: "cancelled" }
  | { type: "failed"; error: unknown };

const cancel = (taskId: string) =>
  invoke("cancel_storage_check", { taskId }).catch(() => {});

function pageRange(range: string, total: number): number[] | undefined {
  if (!range.trim() || range.length > 180) return;
  const pages = new Set<number>();
  for (const chunk of range.trim().split(/[,，]/)) {
    const match = /^\s*(\d+)(?:\s*[-–]\s*(\d+))?\s*$/.exec(chunk);
    if (!match) return;
    const first = Number(match[1]);
    const last = Number(match[2] ?? match[1]);
    if (first < 1 || last < first || last > total || last - first >= 32) return;
    for (let page = first; page <= last; page++) pages.add(page - 1);
    if (pages.size > 32) return;
  }
  return [...pages].sort((a, b) => a - b);
}

export function OcrPanel({
  session,
  page,
  total,
  pages,
  ready,
  refresh,
  close,
}: {
  session: string;
  page: number;
  total: number;
  pages: OcrPage[];
  ready: boolean;
  refresh: () => void;
  close: () => void;
}) {
  const [resources, setResources] = useState<Resources>();
  const [language, setLanguage] = useState<Language>("english");
  const [range, setRange] = useState(String(page));
  const [status, setStatus] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const task = useRef<{
    id?: string;
    cancelled: boolean;
    finished: boolean;
  } | null>(null);
  const live = useRef(false);
  useEffect(() => {
    live.current = true;
    void invoke<Resources>("get_ocr_resources")
      .then((value) => {
        if (live.current) setResources(value);
      })
      .catch((error) => {
        if (live.current) setStatus(errorMessage(error));
      });
    return () => {
      live.current = false;
      const current = task.current;
      if (!current || current.finished) return;
      current.cancelled = true;
      if (current.id) void cancel(current.id);
    };
  }, []);

  const selected = pageRange(range, total);
  const recognized = pages.find((item) => item.pageIndex === page - 1);
  const available =
    language === "english" ? resources?.english : resources?.bilingual;
  function start() {
    if (!selected || !available || !ready || busy) return;
    const current: NonNullable<typeof task.current> = {
      cancelled: false,
      finished: false,
    };
    task.current = current;
    setBusy(true);
    setWarnings([]);
    setStatus("正在准备本地识别…");
    const events = new Channel<Event>();
    events.onmessage = (event) => {
      if (!live.current || task.current !== current) return;
      switch (event.type) {
        case "indexing":
          setStatus(event.message);
          break;
        case "recognizing":
          setStatus(
            `正在识别第 ${event.page + 1} 页 · 已处理 ${event.completed} / ${event.total} 页`,
          );
          break;
        case "page":
          if (event.warning)
            setWarnings((old) => [
              ...old,
              `第 ${event.page + 1} 页 · ${event.warning}`,
            ]);
          if (event.confidence !== null) refresh();
          break;
        case "finished":
          current.finished = true;
          setBusy(false);
          setStatus(
            `已识别 ${event.success} 页，跳过 ${event.skipped} 页，失败 ${event.failed} 页。`,
          );
          refresh();
          break;
        case "cancelled":
          current.finished = true;
          setBusy(false);
          setStatus("已停止，已完成的页面可继续使用。");
          refresh();
          break;
        case "failed":
          current.finished = true;
          setBusy(false);
          setStatus(errorMessage(event.error));
          refresh();
          break;
      }
    };
    void invoke<string>("start_ocr", {
      sessionId: session,
      pages: selected,
      language,
      events,
    })
      .then((id) => {
        current.id = id;
        if (current.cancelled && !current.finished) void cancel(id);
      })
      .catch((error) => {
        current.finished = true;
        if (!live.current || task.current !== current) return;
        setStatus(errorMessage(error));
        setBusy(false);
      });
  }

  async function remove() {
    setBusy(true);
    try {
      await invoke("remove_ocr_layer", { sessionId: session, page: page - 1 });
      if (!live.current) return;
      setStatus(`已移除第 ${page} 页的识别文字及检索索引。`);
      refresh();
      setConfirmRemove(false);
    } catch (error) {
      if (live.current) setStatus(errorMessage(error));
    } finally {
      if (live.current) setBusy(false);
    }
  }

  return (
    <section
      className="reading-popover ocr-panel"
      aria-label="本地扫描识别"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          close();
        }
      }}
    >
      <header className="actions">
        <strong>本地扫描识别</strong>
        <button className="quiet" aria-label="关闭扫描识别" onClick={close}>
          ×
        </button>
      </header>
      <div className="ocr-panel-fields">
        <label>
          页码
          <input
            aria-label="OCR 页码"
            value={range}
            onChange={(event) => setRange(event.target.value)}
            maxLength={180}
            disabled={busy}
            placeholder="如 1-5, 8"
          />
        </label>
        <label>
          语言
          <select
            aria-label="OCR 语言"
            value={language}
            disabled={busy}
            onChange={(event) => setLanguage(event.target.value as Language)}
          >
            <option value="english">英语</option>
            <option value="chineseEnglish">简体中文与英语</option>
          </select>
        </label>
      </div>
      <p>
        {resources
          ? available
            ? `${resources.engineVersion} · 离线${resources.orientation ? "" : " · 缺少方向识别模型"}`
            : "缺少本地引擎或所选语言模型。请安装 Tesseract 5 和语言包后重开此面板。"
          : "正在检查本地 OCR 资源…"}
      </p>
      {!selected && <p>填写本篇文献中的页码，单次最多 32 页。</p>}
      {!ready && <p>正在准备原文索引…</p>}
      {recognized?.state === "native" && <p>当前页已有可靠文字层。</p>}
      {recognized?.confidence != null && (
        <p>
          当前页识别置信度 {Math.round(recognized.confidence * 100)}%
          {recognized.confidence < 0.55 && " · 请核对原版"}。
        </p>
      )}
      <div className="actions">
        {busy && task.current && !task.current.finished ? (
          <button
            onClick={() => {
              const current = task.current;
              if (!current) return;
              current.cancelled = true;
              if (current.id) void cancel(current.id);
            }}
          >
            停止识别
          </button>
        ) : (
          <button
            className="primary"
            onClick={start}
            disabled={!selected || !available || !ready || busy}
          >
            开始离线识别
          </button>
        )}
        {recognized?.state === "recognized" && !busy && (
          <button onClick={() => setConfirmRemove(true)}>移除本页识别</button>
        )}
      </div>
      {confirmRemove && (
        <div className="ocr-remove">
          <p>移除本页可选文字和检索结果。已保存的标记仍可定位到原图。</p>
          <div className="actions">
            <button onClick={() => void remove()} disabled={busy}>
              确认移除
            </button>
            <button onClick={() => setConfirmRemove(false)}>取消</button>
          </div>
        </div>
      )}
      {status && <p role="status">{status}</p>}
      {!!warnings.length && (
        <ul>
          {warnings.map((warning, index) => (
            <li key={index}>{warning}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
