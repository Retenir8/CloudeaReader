import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { errorMessage } from "../../services/ipc";

export type Tier = "light" | "deep";
type Protocol = "openAi" | "gemini" | "ollama";
type Profile = {
  protocol: Protocol;
  baseUrl: string;
  model: string;
  enabledOffline: boolean;
  supportsImages: boolean;
};
type ProfileStatus = { profile: Profile; hasKey: boolean };
const bases: Record<Protocol, string> = {
  openAi: "https://api.openai.com/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta",
  ollama: "http://127.0.0.1:11434/v1",
};

export function ModelSettings() {
  const [tier, setTier] = useState<Tier>("light");
  return (
    <div className="model-settings">
      <label>
        配置
        <select
          value={tier}
          onChange={(event) => setTier(event.target.value as Tier)}
        >
          <option value="light">轻量模型</option>
          <option value="deep">深度模型</option>
        </select>
      </label>
      <ProfileForm key={tier} tier={tier} />
    </div>
  );
}

function ProfileForm({ tier }: { tier: Tier }) {
  const [profile, setProfile] = useState<Profile>({
    protocol: "openAi",
    baseUrl: bases.openAi,
    model: "",
    enabledOffline: false,
    supportsImages: false,
  });
  const [exists, setExists] = useState(false);
  const [hasKey, setHasKey] = useState(false);
  const [busy, setBusy] = useState(true);
  const [status, setStatus] = useState("");
  useEffect(() => {
    let live = true;
    void invoke<ProfileStatus | null>("ai_profile", { tier })
      .then((saved) => {
        if (!live || !saved) return;
        setProfile(saved.profile);
        setHasKey(saved.hasKey);
        setExists(true);
      })
      .catch((e) => {
        if (live) setStatus(errorMessage(e));
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [tier]);
  async function act(
    command: "save_ai_profile" | "test_ai_profile" | "remove_ai_profile",
    key = "",
  ) {
    setBusy(true);
    try {
      await invoke(
        command,
        command === "save_ai_profile"
          ? { tier, profile, key: key.trim() || null }
          : { tier },
      );
      const saved = await invoke<ProfileStatus | null>("ai_profile", { tier });
      setExists(!!saved);
      setHasKey(saved?.hasKey ?? false);
      if (saved) setProfile(saved.profile);
      setStatus(
        {
          save_ai_profile: "模型配置已保存",
          test_ai_profile: "模型列表接口可连接",
          remove_ai_profile: "已移除模型配置",
        }[command],
      );
    } catch (e) {
      setStatus(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const secret = event.currentTarget.elements.namedItem("key");
        if (secret instanceof HTMLInputElement) {
          void act("save_ai_profile", secret.value);
          secret.value = "";
        }
      }}
    >
      <label>
        协议
        <select
          value={profile.protocol}
          onChange={(event) => {
            const protocol = event.target.value as Protocol;
            setProfile({
              protocol,
              baseUrl: bases[protocol],
              model: "",
              enabledOffline: false,
              supportsImages: false,
            });
          }}
        >
          <option value="openAi">OpenAI 兼容</option>
          <option value="gemini">Gemini 原生</option>
          <option value="ollama">本机 Ollama</option>
        </select>
      </label>
      <label>
        API 基地址
        <input
          type="url"
          required
          value={profile.baseUrl}
          onChange={(event) =>
            setProfile({ ...profile, baseUrl: event.target.value })
          }
        />
      </label>
      <label>
        模型名称
        <input
          required
          value={profile.model}
          onChange={(event) =>
            setProfile({ ...profile, model: event.target.value })
          }
        />
      </label>
      <label>
        API Key
        <input
          name="key"
          type="password"
          autoComplete="off"
          placeholder={hasKey ? "已存入系统凭据库" : "输入密钥"}
        />
      </label>
      {profile.protocol === "ollama" && (
        <label>
          <input
            type="checkbox"
            checked={profile.enabledOffline}
            onChange={(event) =>
              setProfile({ ...profile, enabledOffline: event.target.checked })
            }
          />{" "}
          纯离线模式允许本机 Ollama
        </label>
      )}
      <label>
        <input
          type="checkbox"
          checked={profile.supportsImages}
          onChange={(event) =>
            setProfile({ ...profile, supportsImages: event.target.checked })
          }
        />
        此模型支持图片输入
      </label>
      <div className="actions">
        <button disabled={busy}>保存模型</button>
        {exists && (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() => void act("test_ai_profile")}
            >
              测试连接
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void act("remove_ai_profile")}
            >
              移除模型
            </button>
          </>
        )}
      </div>
      {status && <p role="status">{status}</p>}
    </form>
  );
}
