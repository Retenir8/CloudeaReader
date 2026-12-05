import { Channel, invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { errorMessage } from "../../services/ipc";

type IndexEvent =
  | { type: "progress"; stage: string }
  | { type: "ready" }
  | { type: "failed"; error: { message: string } };

export function useDocumentIndex(id: string, enabled: boolean) {
  const [ready, setReady] = useState(false);
  const [message, setMessage] = useState("正在准备文献索引…");
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    let done = false;
    let task: string | undefined;
    const cancel = () => {
      if (task && !done)
        void invoke("cancel_storage_check", { taskId: task }).catch(() => {});
    };
    const events = new Channel<IndexEvent>();
    events.onmessage = (event) => {
      if (!live) return;
      if (event.type === "progress") {
        setMessage(event.stage);
        return;
      }
      done = true;
      setReady(event.type === "ready");
      setMessage(event.type === "failed" ? event.error.message : "");
    };
    void invoke<string>("start_parse", { id, events })
      .then((value) => {
        task = value;
        if (!live) cancel();
      })
      .catch((error) => {
        if (live) setMessage(errorMessage(error));
      });
    return () => {
      live = false;
      cancel();
    };
  }, [id, enabled]);
  return { ready, message };
}
