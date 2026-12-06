import { useState } from "react";
import { StoragePanel } from "../../StoragePanel";
import { ModelSettings } from "../companion/ModelSettings";
import { SecuritySettings } from "../security/SecuritySettings";
import { ShortcutSettings } from "./ShortcutSettings";
import type { Shortcuts } from "./shortcuts";
import {
  readingAppearance,
  saveAppearance,
  themes,
  type Appearance,
} from "./appearance";

export function Settings({
  native,
  activate,
  diagnostics,
  shortcuts,
  changeShortcuts,
}: {
  native: boolean;
  activate: () => void;
  diagnostics?: () => void;
  shortcuts: Shortcuts;
  changeShortcuts: (shortcuts: Shortcuts) => void;
}) {
  const [appearance, setAppearance] = useState(readingAppearance);
  const [message, setMessage] = useState("");
  function change(value: Appearance) {
    try {
      saveAppearance(value);
      setAppearance(value);
      setMessage("");
    } catch {
      setMessage("无法保存界面偏好");
    }
  }
  return (
    <div className="settings-page">
      <section className="settings-section">
        <h2>阅读偏好</h2>
        <div className="setting-row">
          <div>
            <strong>主题</strong>
            <p>用作新文献的默认阅读主题</p>
          </div>
          <div className="theme-switch" role="group" aria-label="默认阅读主题">
            {themes.map((theme) => (
              <button
                key={theme.id}
                aria-pressed={appearance.theme === theme.id}
                onClick={() => change({ ...appearance, theme: theme.id })}
              >
                {theme.label}
              </button>
            ))}
          </div>
        </div>
        <label className="setting-row">
          <span>减少动态效果</span>
          <input
            type="checkbox"
            checked={appearance.reduceMotion}
            onChange={(event) =>
              change({ ...appearance, reduceMotion: event.target.checked })
            }
          />
        </label>
        {message && <p role="status">{message}</p>}
      </section>
      {native && (
        <>
          <ShortcutSettings shortcuts={shortcuts} change={changeShortcuts} />
          <section className="settings-section">
            <h2>AI 共读 · BYOK</h2>
            <ModelSettings />
          </section>
          <section className="settings-section">
            <StoragePanel />
            <SecuritySettings />
            <button onClick={activate}>离线授权</button>
            {diagnostics && <button onClick={diagnostics}>内核验证</button>}
          </section>
        </>
      )}
    </div>
  );
}
