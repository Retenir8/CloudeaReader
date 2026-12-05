import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { errorMessage } from "../../services/ipc";

type License = {
  machineCode: string | null;
  licensed: boolean;
  message: string;
  expiresAt: number | null;
  features: string[];
};

export function SecuritySettings() {
  const [license, setLicense] = useState<License>();
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const [restoring, setRestoring] = useState(false);
  useEffect(() => {
    void invoke<License>("license_status")
      .then(setLicense)
      .catch((err) => setMessage(errorMessage(err)));
  }, []);
  async function install(file?: File) {
    if (!file) return;
    if (file.size > 16000) {
      setMessage("授权文件大小无效");
      return;
    }
    setPending(true);
    try {
      setLicense(
        await invoke<License>("install_license", { file: await file.text() }),
      );
      setMessage("授权已保存");
    } catch (err) {
      setMessage(errorMessage(err));
    } finally {
      setPending(false);
    }
  }
  async function backup(password: string) {
    setPending(true);
    setMessage("");
    try {
      const done = await invoke<boolean>(
        restoring ? "import_backup" : "export_backup",
        { password },
      );
      if (done && restoring) window.location.reload();
      else if (done) setMessage("已保存加密备份");
    } catch (err) {
      setMessage(errorMessage(err));
    } finally {
      setPending(false);
    }
  }
  return (
    <>
      <details className="security-settings">
        <summary>离线授权</summary>
        {license && (
          <div>
            <p>
              {license.message}
              {license.expiresAt
                ? " · 到期 " +
                  new Date(license.expiresAt * 1000).toLocaleDateString()
                : ""}
            </p>
            {license.machineCode && (
              <label>
                本机机器码
                <input
                  readOnly
                  value={license.machineCode}
                  onFocus={(event) => event.currentTarget.select()}
                />
              </label>
            )}
            <p>远程共读使用离线授权。本机阅读与备份可直接使用。</p>
          </div>
        )}
        <label>
          导入授权文件
          <input
            type="file"
            accept=".cloudea-license,.json,application/json"
            disabled={pending}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              void install(file);
            }}
          />
        </label>
      </details>
      <details className="security-settings">
        <summary>加密备份与恢复</summary>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const field =
              event.currentTarget.elements.namedItem("backupPassword");
            if (field instanceof HTMLInputElement) {
              void backup(field.value);
              field.value = "";
            }
          }}
        >
          <label>
            操作
            <select
              value={restoring ? "restore" : "export"}
              onChange={(event) =>
                setRestoring(event.target.value === "restore")
              }
              disabled={pending}
            >
              <option value="export">导出备份</option>
              <option value="restore">从备份恢复</option>
            </select>
          </label>
          {restoring && (
            <p>恢复完成后将打开备份资料库。现有资料库仍保存在本机。</p>
          )}
          <label>
            备份口令
            <input
              type="password"
              name="backupPassword"
              autoComplete="off"
              minLength={12}
              maxLength={1024}
              required
            />
          </label>
          <button disabled={pending}>
            {pending
              ? "正在处理…"
              : restoring
                ? "选择备份并恢复"
                : "选择位置并导出"}
          </button>
        </form>
      </details>
      {message && <p role="status">{message}</p>}
    </>
  );
}
