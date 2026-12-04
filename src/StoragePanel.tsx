import { useEffect, useState } from "react";
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { errorMessage } from "./services/ipc";
type Mode = "offline" | "onDemand";
type Status = { networkMode: Mode; licensed: boolean };
type Update =
  | { type: "progress" | "finished"; verified: number }
  | { type: "failed"; error: { message: string } };
export function StoragePanel() {
  const [mode, setMode] = useState<Mode | null>(null),
    [message, setMessage] = useState("正在解锁本地资料库"),
    [pending, setPending] = useState(false),
    [task, setTask] = useState<string | null>(null);
  async function load() {
    try {
      const status = await invoke<Status>("get_storage_status");
      setMode(status.networkMode);
      setMessage("加密资料库已就绪");
    } catch (e) {
      setMessage(errorMessage(e));
    }
  }
  useEffect(() => {
    if (isTauri()) void load();
  }, []);
  if (!isTauri()) return null;
  async function changeMode(next: Mode) {
    setPending(true);
    try {
      await invoke("set_network_mode", { mode: next });
      setMode(next);
      setMessage("网络偏好已保存");
    } catch (e) {
      setMessage(errorMessage(e));
    } finally {
      setPending(false);
    }
  }
  async function check() {
    setPending(true);
    setMessage("正在检查文献文件");
    let finished = false;
    const events = new Channel<Update>();
    events.onmessage = (e) => {
      if (e.type === "progress") {
        setMessage("已检查 " + e.verified + " 份文献");
        return;
      }
      finished = true;
      setTask(null);
      setPending(false);
      setMessage(
        e.type === "failed"
          ? e.error.message
          : "完整性检查完成 · " + e.verified + " 份文献",
      );
    };
    try {
      const id = await invoke<string>("start_storage_check", { events });
      if (!finished) setTask(id);
    } catch (e) {
      setTask(null);
      setPending(false);
      setMessage(errorMessage(e));
    }
  }
  return (
    <section aria-label="本地资料库">
      <h2>本地资料库</h2>
      <p role="status">{message}</p>
      {mode === null ? (
        <button onClick={load}>重试解锁</button>
      ) : (
        <div className="actions">
          <label>
            网络访问{" "}
            <select
              value={mode}
              disabled={pending}
              onChange={(e) => changeMode(e.target.value as Mode)}
            >
              <option value="offline">纯离线</option>
              <option value="onDemand">仅用户主动请求</option>
            </select>
          </label>
          <button disabled={pending} onClick={check}>
            检查加密文献
          </button>
          {task && (
            <button
              onClick={() =>
                invoke("cancel_storage_check", { taskId: task }).catch((e) =>
                  setMessage(errorMessage(e)),
                )
              }
            >
              取消检查
            </button>
          )}
        </div>
      )}
    </section>
  );
}
