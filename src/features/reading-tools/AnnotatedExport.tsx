import { Channel, invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { errorMessage } from "../../services/ipc";

type Skipped = { id: string; pageIndex: number; quote: string; reason: string };
type Preview = {
  title: string;
  pages: number;
  exportable: number;
  skipped: Skipped[];
  signed: boolean;
  restricted: boolean;
  stamp: string;
};
type Result = {
  path: string;
  exportedAnnotations: number;
  skipped: Skipped[];
  signatureWarning: boolean;
  sourceHashUnchanged: boolean;
};
type ExportEvent =
  | { type: "progress"; stage: string }
  | { type: "finished"; result: Result }
  | { type: "failed"; error: { message: string; code: string } };

export function AnnotatedExport({
  document,
  close,
}: {
  document: string;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const live = useRef(false);
  const request = useRef<Promise<string | null> | null>(null);
  const [options, setOptions] = useState({ highlights: true, notes: true });
  const [preview, setPreview] = useState<Preview>();
  const [skips, setSkips] = useState(false);
  const [signed, setSigned] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(true);
  const [refresh, recheck] = useState(0);
  const [status, setStatus] = useState("");
  const [result, setResult] = useState<Result>();

  useEffect(() => {
    live.current = true;
    dialog.current?.showModal();
    return () => {
      live.current = false;
      void request.current
        ?.then((taskId) =>
          taskId ? invoke("cancel_storage_check", { taskId }) : undefined,
        )
        .catch(() => {});
    };
  }, []);

  useEffect(() => {
    let active = true;
    setPreview(undefined);
    setSkips(false);
    setSigned(false);
    setStatus("");
    setChecking(options.highlights || options.notes);
    if (options.highlights || options.notes)
      void invoke<Preview>("preview_annotated_pdf_export", {
        document,
        options,
      })
        .then((next) => {
          if (active) setPreview(next);
        })
        .catch((error) => {
          if (active) setStatus(errorMessage(error));
        })
        .finally(() => {
          if (active) setChecking(false);
        });
    return () => {
      active = false;
    };
  }, [document, options, refresh]);

  function stop() {
    setStatus("正在停止导出…");
    void request.current
      ?.then((taskId) =>
        taskId ? invoke("cancel_storage_check", { taskId }) : undefined,
      )
      .catch((error) => setStatus(errorMessage(error)));
  }
  function start() {
    if (!preview || request.current) return;
    setBusy(true);
    setStatus("请选择副本的保存位置");
    const events = new Channel<ExportEvent>();
    events.onmessage = (event) => {
      if (!live.current) return;
      if (event.type === "progress") {
        setStatus(event.stage);
        return;
      }
      request.current = null;
      setBusy(false);
      if (event.type === "finished") {
        setResult(event.result);
        setStatus("副本已保存");
      } else {
        if (event.error.code === "PDF_EXPORT_CHANGED") recheck((n) => n + 1);
        setStatus(
          event.error.code === "CANCELLED" ? "导出已取消" : event.error.message,
        );
      }
    };
    const task = invoke<string | null>("export_annotated_pdf", {
      confirmation: {
        document,
        options,
        stamp: preview.stamp,
        allowSkipped: skips,
        allowSignatureChange: signed,
      },
      events,
    });
    request.current = task;
    void task
      .then((id) => {
        if (!id && live.current) {
          request.current = null;
          setBusy(false);
          setStatus("已取消选择保存位置");
        }
      })
      .catch((error) => {
        if (!live.current) return;
        request.current = null;
        setBusy(false);
        setStatus(errorMessage(error));
      });
  }

  const allowed =
    preview &&
    !preview.restricted &&
    preview.exportable > 0 &&
    (!preview.signed || signed) &&
    (!preview.skipped.length || skips);
  return (
    <dialog
      className="annotated-export"
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        if (busy) stop();
        else close();
      }}
    >
      <header>
        <h2>导出带标注的 PDF 副本</h2>
        <button
          className="quiet"
          aria-label="关闭 PDF 导出"
          onClick={busy ? stop : close}
        >
          {busy ? "停止" : "×"}
        </button>
      </header>
      {result ? (
        <>
          <p>
            {result.exportedAnnotations} 条 PDF 注释 ·{" "}
            {result.sourceHashUnchanged
              ? "原件哈希核对通过"
              : "原件哈希状态未知"}
          </p>
          <p className="export-output" title={result.path}>
            {result.path}
          </p>
          {result.signatureWarning && (
            <p>副本中原 PDF 的数字签名可能已失效。</p>
          )}
          {!!result.skipped.length && (
            <p>已按确认跳过 {result.skipped.length} 段未定位的标注。</p>
          )}
          <div className="actions">
            <button className="primary" onClick={close}>
              完成
            </button>
          </div>
        </>
      ) : (
        <>
          {preview && (
            <p className="export-summary">
              <strong>{preview.title}</strong>
              <span>
                {preview.pages} 页 · {preview.exportable} 条可导出注释
              </span>
            </p>
          )}
          <fieldset className="export-options" disabled={busy}>
            <label>
              <input
                type="checkbox"
                checked={options.highlights}
                onChange={(event) =>
                  setOptions({ ...options, highlights: event.target.checked })
                }
              />
              保留高光
            </label>
            <label>
              <input
                type="checkbox"
                checked={options.notes}
                onChange={(event) =>
                  setOptions({ ...options, notes: event.target.checked })
                }
              />
              保留批注内容
            </label>
            <span>标准可编辑 PDF 注释</span>
            <label>
              <input type="checkbox" disabled />
              扁平化外观（暂不可用）
            </label>
          </fieldset>
          <p>请另存为新 PDF。副本为明文，可用其他阅读器打开。</p>
          {preview?.restricted && (
            <p role="alert">原 PDF 有密码或修改权限限制，当前无法导出。</p>
          )}
          {preview?.signed && (
            <label className="export-confirmation">
              <input
                type="checkbox"
                checked={signed}
                disabled={busy}
                onChange={(event) => setSigned(event.target.checked)}
              />
              我了解副本可能使原有数字签名失效
            </label>
          )}
          {!!preview?.skipped.length && (
            <>
              <details>
                <summary>{preview.skipped.length} 段标注无法可靠定位</summary>
                <ul>
                  {preview.skipped.map((item, index) => (
                    <li key={`${item.id}:${index}`}>
                      第 {item.pageIndex + 1} 页 · {item.reason}
                      <q>{item.quote}</q>
                    </li>
                  ))}
                </ul>
              </details>
              <label className="export-confirmation">
                <input
                  type="checkbox"
                  checked={skips}
                  disabled={busy}
                  onChange={(event) => setSkips(event.target.checked)}
                />
                跳过上述标注
              </label>
            </>
          )}
          <div className="actions">
            <button className="quiet" onClick={busy ? stop : close}>
              {busy ? "停止导出" : "取消"}
            </button>
            <button
              className="primary"
              disabled={busy || checking || !allowed}
              onClick={start}
            >
              选择位置并导出
            </button>
          </div>
        </>
      )}
      {(status || checking) && (
        <p role="status">{status || "正在检查原 PDF 和标注…"}</p>
      )}
    </dialog>
  );
}
