import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { errorMessage } from "../../services/ipc";
import {
  defaultShortcuts,
  shortcutChord,
  shortcutLabel,
  type ShortcutAction,
  type Shortcuts,
} from "./shortcuts";

const labels: Record<ShortcutAction, string> = {
  import: "导入文献",
  settings: "阅读设置",
  pet: "金毛伴读",
  reflow: "切换原版与重排",
  zoomIn: "放大",
  zoomOut: "缩小",
  fit: "恢复默认缩放",
  fullscreen: "切换全屏",
};

export function ShortcutSettings({
  shortcuts,
  change,
}: {
  shortcuts: Shortcuts;
  change: (keys: Shortcuts) => void;
}) {
  const [recording, setRecording] = useState<ShortcutAction>();
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  async function save(value: Shortcuts) {
    setSaving(true);
    setStatus("");
    try {
      await invoke("set_shortcuts", { shortcuts: value });
      change(value);
      setRecording(undefined);
      setStatus("已保存");
    } catch (error) {
      setStatus(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className="settings-section shortcut-settings">
      <h2>快捷键</h2>
      <p>选择一个操作后按下组合键。阅读时可用 Ctrl + 滚轮平滑缩放。</p>
      <div className="shortcut-grid">
        {(Object.keys(labels) as ShortcutAction[]).map((action) => (
          <div className="setting-row" key={action}>
            <span>{labels[action]}</span>
            <button
              type="button"
              disabled={saving}
              aria-label={`设置${labels[action]}快捷键`}
              aria-pressed={recording === action}
              onClick={() => {
                setRecording(action);
                setStatus("");
              }}
              onBlur={() =>
                setRecording((current) =>
                  current === action ? undefined : current,
                )
              }
              onKeyDown={(event) => {
                if (recording !== action || saving || event.key === "Tab")
                  return;
                event.stopPropagation();
                if (event.key === "Escape") {
                  event.preventDefault();
                  setRecording(undefined);
                  return;
                }
                const combo = shortcutChord(event.nativeEvent);
                if (!combo) return;
                event.preventDefault();
                if (
                  Object.entries(shortcuts).some(
                    ([key, value]) => key !== action && value === combo,
                  )
                ) {
                  setStatus("这个组合键已分配给其他操作");
                  return;
                }
                void save({ ...shortcuts, [action]: combo });
              }}
            >
              {recording === action ? (
                "按下快捷键…"
              ) : (
                <kbd>{shortcutLabel(shortcuts[action])}</kbd>
              )}
            </button>
          </div>
        ))}
      </div>
      <button
        className="quiet"
        disabled={saving}
        onClick={() => void save(defaultShortcuts)}
      >
        还原默认快捷键
      </button>
      {status && <p role="status">{status}</p>}
    </section>
  );
}
