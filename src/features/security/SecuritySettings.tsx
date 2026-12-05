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

export function Activation({ back }: { back: () => void }) {
  const [license, setLicense] = useState<License>();
  const [message, setMessage] = useState("正在读取授权状态…");
  const [pending, setPending] = useState(false);
  const [content, setContent] = useState("");
  useEffect(() => {
    void invoke<License>("license_status")
      .then((status) => {
        setLicense(status);
        setMessage("");
      })
      .catch((err) => setMessage(errorMessage(err)));
  }, []);
  async function install(text: string) {
    if (!text.trim() || new TextEncoder().encode(text).length > 16000) {
      setMessage("请输入不超过 16 KB 的授权内容");
      return;
    }
    setPending(true);
    try {
      setLicense(await invoke<License>("install_license", { file: text }));
      setContent("");
      setMessage("授权已保存");
    } catch (err) {
      setMessage(errorMessage(err));
    } finally {
      setPending(false);
    }
  }
  const machineCode = license?.machineCode;
  return (
    <section className="activation-card" aria-labelledby="activate-title">
      <h1 id="activate-title">激活 CloudeaReader</h1>
      <p>使用签发给本机的授权开启远程共读。</p>
      {license && (
        <>
          <p>
            {license.message}
            {license.expiresAt
              ? " · 到期 " +
                new Date(license.expiresAt * 1000).toLocaleDateString()
              : ""}
          </p>
          {machineCode && (
            <div className="machine-code">
              <label>
                本机机器码
                <input
                  readOnly
                  value={machineCode}
                  onFocus={(event) => event.currentTarget.select()}
                />
              </label>
              <button
                onClick={() =>
                  void navigator.clipboard.writeText(machineCode).then(
                    () => setMessage("已复制机器码"),
                    () => setMessage("复制失败，可选中机器码手动复制"),
                  )
                }
              >
                复制
              </button>
            </div>
          )}
        </>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void install(content);
        }}
      >
        <label>
          授权内容
          <textarea
            value={content}
            maxLength={16000}
            rows={4}
            onChange={(event) => setContent(event.target.value)}
          />
        </label>
        <button className="primary" disabled={pending || !content.trim()}>
          {pending ? "正在验证…" : "验证授权"}
        </button>
      </form>
      <label>
        导入授权文件
        <input
          type="file"
          accept=".cloudea-license,.json,application/json"
          disabled={pending}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (!file) return;
            if (file.size > 16000) {
              setMessage("授权文件大小无效");
              return;
            }
            void file
              .text()
              .then(install)
              .catch((error) => setMessage(errorMessage(error)));
          }}
        />
      </label>
      {message && <p role="status">{message}</p>}
      <button className="quiet" onClick={back}>
        返回设置
      </button>
    </section>
  );
}

export function SecuritySettings() {
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const [restoring, setRestoring] = useState(false);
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
