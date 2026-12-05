import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Sample } from "./Sample";
import { StoragePanel } from "./StoragePanel";
import { Bookshelf } from "./pages/Bookshelf/Bookshelf";
import { runProbe, errorMessage, type Probe } from "./services/ipc";
import "./style.css";
import "./editorial.css";
const checks: [Probe, string][] = [
  ["pdfium", "提取字符坐标"],
  ["storage", "验证加密数据库"],
  ["keyring", "验证系统钥匙串"],
];
function App() {
  const [diagnostics, setDiagnostics] = useState(false);
  const [debug, setDebug] = useState(false);
  const [status, setStatus] = useState("正在连接"),
    [busy, setBusy] = useState(false),
    [log, setLog] = useState<string[]>([]);
  useEffect(() => {
    if (isTauri()) {
      void invoke<boolean>("app_is_debug")
        .then(setDebug)
        .catch(() => {});
      invoke<string>("get_app_status")
        .then((s) => setStatus(s + " 桌面内核已连接"))
        .catch((e) => setStatus(errorMessage(e)));
    } else setStatus("浏览器预览 · 原生验证需要桌面窗口");
  }, []);
  async function check(kind: Probe) {
    setBusy(true);
    setLog([]);
    const append = (s: string) => setLog((prev) => [...prev, s]);
    try {
      append(await runProbe(kind, append));
    } catch (e) {
      append(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  if (!diagnostics)
    return (
      <Bookshelf diagnostics={debug ? () => setDiagnostics(true) : undefined} />
    );
  return (
    <main className="mx-auto">
      <header>
        <strong>CloudeaReader</strong>
        <span>开发验证 · 01</span>
      </header>
      <h1>阅读内核验证</h1>
      <Sample />
      <section>
        <h2>Windows 原生能力</h2>
        <p>{status}</p>
        <div className="actions">
          {checks.map(([key, label]) => (
            <button
              disabled={!isTauri() || busy}
              key={key}
              onClick={() => check(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <output aria-live="polite">{log.join(" · ")}</output>
      </section>
      <StoragePanel />
      <button onClick={() => setDiagnostics(false)}>返回书架</button>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
