import { Channel, invoke } from "@tauri-apps/api/core";
import {
  useEffect,
  useImperativeHandle,
  useReducer,
  useRef,
  useState,
  type Ref,
} from "react";
import { errorMessage } from "../../services/ipc";
import type { Anchor, SelectedText } from "../reading-tools/anchors";
import type { ReadingContext } from "./useReadingContext";
import { transition } from "./state";
import { portraits } from "./artwork";
import type { Action, AiEvent, Citation, Preview, Scope, Sentence } from "./ai";
import type { Tier } from "./ModelSettings";

type Running = {
  task?: string;
  session: string;
  cancelled: boolean;
};
export type Feed = { text: SelectedText; anchor: Anchor | null; token: number };

export function Pet({
  context,
  feed,
  session,
  hidden,
  setHidden,
  removeFeed,
  jump,
  onExpanded,
  suspended,
  closeRef,
}: {
  context?: ReadingContext;
  feed?: Feed;
  session?: string;
  hidden: boolean;
  setHidden: (hidden: boolean) => void;
  removeFeed: () => void;
  jump: (anchor: Anchor) => void;
  onExpanded: (open: boolean) => void;
  suspended: boolean;
  closeRef: Ref<() => void>;
}) {
  const [state, dispatch] = useReducer(transition, "idle");
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [prefs, setPrefs] = useState({ small: false, sleepSeconds: 60 });
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [error, setError] = useState("");
  const [attached, setAttached] = useState<Feed>();
  const [action, setAction] = useState<Action>("ask");
  const [scope, setScope] = useState<Scope>("viewport");
  const [tier, setTier] = useState<Tier | "auto">("auto");
  const [history, setHistory] = useState(false);
  const [configured, setConfigured] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const [preparing, setPreparing] = useState(false);
  const [citations, setCitations] = useState<Citation[]>([]);
  const [analysis, setAnalysis] = useState<Sentence | null>(null);
  const [missing, setMissing] = useState(false);
  const [usage, setUsage] = useState("");
  const previewRequest = useRef(0);
  const running = useRef<Running | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const expanded =
    !hidden && !suspended && state !== "idle" && state !== "sleeping";
  const streaming = sending || state === "thinking" || state === "streaming";
  function stop() {
    const job = running.current;
    if (!job) return;
    running.current = null;
    job.cancelled = true;
    if (job.task)
      void invoke("cancel_ai", {
        sessionId: job.session,
        requestId: job.task,
      }).catch(() => {});
  }
  function close() {
    stop();
    previewRequest.current++;
    setPreparing(false);
    setSending(false);
    setStopping(false);
    setPreview(undefined);
    dispatch("close");
  }
  useImperativeHandle(closeRef, () => close);
  useEffect(() => onExpanded(expanded), [expanded, onExpanded]);
  useEffect(() => {
    if (state !== "completed") return;
    const timer = setTimeout(() => dispatch("open"), 4000);
    return () => clearTimeout(timer);
  }, [state]);
  useEffect(() => {
    let active = true;
    void invoke<typeof prefs>("get_pet_preferences")
      .then((value) => {
        if (active) setPrefs(value);
      })
      .catch(() => {});
    void Promise.all(
      ["light", "deep"].map((tier) => invoke("ai_profile", { tier })),
    )
      .then((profiles) => {
        if (active) setConfigured(profiles.some(Boolean));
      })
      .catch(() => {});
    return () => {
      active = false;
      stop();
    };
  }, []);
  useEffect(() => {
    if (!feed) return;
    stop();
    previewRequest.current++;
    setPreparing(false);
    setSending(false);
    setStopping(false);
    setAttached(feed);
    setScope("selection");
    setPreview(undefined);
    setAnswer("");
    setError("");
    dispatch("open");
  }, [feed]);
  useEffect(() => {
    if (expanded) input.current?.focus({ preventScroll: true });
  }, [expanded]);
  useEffect(() => {
    if (hidden) close();
  }, [hidden]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const awake = () => {
      dispatch("wake");
      clearTimeout(timer);
      timer = setTimeout(() => dispatch("sleep"), prefs.sleepSeconds * 1000);
    };
    const key = (event: KeyboardEvent) => {
      if (suspended) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "j") {
        event.preventDefault();
        if (expanded) close();
        else {
          setHidden(false);
          dispatch("open");
        }
      } else if (
        event.key === "Escape" &&
        expanded &&
        !(
          event.target instanceof Element &&
          event.target.closest(".reference-card")
        )
      ) {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    };
    window.addEventListener("keydown", key, true);
    window.addEventListener("keydown", awake);
    window.addEventListener("pointerdown", awake);
    window.addEventListener("scroll", awake, true);
    awake();
    return () => {
      clearTimeout(timer);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("keydown", awake);
      window.removeEventListener("pointerdown", awake);
      window.removeEventListener("scroll", awake, true);
    };
  }, [expanded, setHidden, prefs.sleepSeconds, suspended]);

  async function preference(value: typeof prefs) {
    setPrefs(value);
    await invoke("set_pet_preferences", { preferences: value }).catch((e) =>
      setError(errorMessage(e)),
    );
  }
  function requestStop() {
    const job = running.current;
    if (!job || job.cancelled) return;
    job.cancelled = true;
    setStopping(true);
    if (job.task)
      void invoke("cancel_ai", {
        sessionId: job.session,
        requestId: job.task,
      }).catch((e) => {
        if (running.current === job) {
          running.current = null;
          setSending(false);
          setStopping(false);
          setError(errorMessage(e));
          dispatch("error");
        }
      });
  }
  async function prepare() {
    if (!session || preparing) return;
    if (attached && !attached.anchor) {
      setError("无法定位选区，请重新选择原文");
      return;
    }
    const request = ++previewRequest.current;
    setPreparing(true);
    setError("");
    try {
      const plan = await invoke<Preview>("prepare_ai", {
        sessionId: session,
        request: {
          question,
          action,
          scope,
          tier: tier === "auto" ? null : tier,
          selection: attached?.anchor,
          includeHistory: history,
        },
      });
      if (request === previewRequest.current) setPreview(plan);
    } catch (error) {
      if (request === previewRequest.current) {
        setError(errorMessage(error));
        dispatch("error");
      }
    } finally {
      if (request === previewRequest.current) setPreparing(false);
    }
  }
  async function send() {
    if (!session || !preview || running.current) return;
    const job: Running = {
      cancelled: false,
      session,
    };
    running.current = job;
    setAnswer("");
    setAnalysis(null);
    setCitations([]);
    setMissing(false);
    setUsage("");
    setError("");
    setPreview(undefined);
    if (state !== "listening") dispatch("open");
    setSending(true);
    setStopping(false);
    const events = new Channel<AiEvent>();
    events.onmessage = (event) => {
      if (running.current !== job) return;
      if (event.type === "started") dispatch("started");
      if (event.type === "delta" && !job.cancelled) {
        dispatch("delta");
        setAnswer((text) => text + event.text);
      }
      if (event.type === "usage")
        setUsage(
          `输入 ${event.inputTokens} · 输出 ${event.outputTokens} Token`,
        );
      if (event.type === "completed") {
        running.current = null;
        setSending(false);
        setStopping(false);
        if (job.cancelled) {
          dispatch("cancel");
          return;
        }
        setAnswer(event.answer);
        setCitations(event.citations);
        setAnalysis(event.analysis);
        setMissing(event.missing);
        dispatch("done");
      }
      if (event.type === "cancelled" || event.type === "error") {
        running.current = null;
        setSending(false);
        setStopping(false);
        if (event.type === "error") setError(event.error.message);
        dispatch(event.type === "error" ? "error" : "cancel");
      }
    };
    try {
      job.task = await invoke<string>("send_ai", {
        sessionId: session,
        previewId: preview.id,
        events,
      });
      if (job.cancelled)
        void invoke("cancel_ai", {
          sessionId: session,
          requestId: job.task,
        }).catch(() => {});
    } catch (error) {
      if (running.current === job) {
        running.current = null;
        setSending(false);
        setStopping(false);
        setError(errorMessage(error));
        dispatch("error");
      }
    }
  }
  if (hidden) return null;
  const page = attached?.text.pageIndex ?? context?.pageIndex;
  return (
    <div
      className={"companion" + (prefs.small ? " companion-small" : "")}
      data-pet-state={state}
      data-viewport-blocks={context?.visibleBlockIds.length ?? 0}
    >
      {expanded && (
        <section
          className="reading-popover pet-bubble"
          aria-label="伴读宠物对话"
        >
          <header className="actions">
            <img
              className="pet-avatar"
              src={portraits[state]}
              alt=""
              width={43}
              height={43}
            />
            <strong>金毛伴读</strong>
            <button onClick={() => setHidden(true)}>隐藏</button>
            <button aria-label="收起伴读宠物" onClick={close}>
              ×
            </button>
          </header>
          {page != null && (
            <p className="pet-location">
              第 {page + 1} 页
              {!attached &&
                context?.currentSection &&
                ` · ${context.currentSection}`}
            </p>
          )}
          {attached && (
            <div className="pet-attachment">
              <blockquote>{attached.text.quote}</blockquote>
              <button
                disabled={preparing || streaming}
                onClick={() => {
                  setAttached(undefined);
                  setScope("viewport");
                  setPreview(undefined);
                  removeFeed();
                }}
              >
                移除选区
              </button>
            </div>
          )}
          <label>
            你的问题
            <textarea
              ref={input}
              value={question}
              maxLength={2000}
              disabled={preparing || streaming}
              onChange={(event) => {
                setQuestion(event.target.value);
                setPreview(undefined);
              }}
              rows={2}
              placeholder="输入问题"
            />
          </label>
          {configured && (
            <fieldset className="ai-choices" disabled={preparing || streaming}>
              <label>
                任务
                <select
                  value={action}
                  onChange={(e) => {
                    setAction(e.target.value as Action);
                    setPreview(undefined);
                  }}
                >
                  <option value="ask">文献问答</option>
                  <option value="explain">术语释义</option>
                  <option value="translate">翻译</option>
                  <option value="analyze">句法拆解</option>
                </select>
              </label>
              <label>
                模型
                <select
                  value={tier}
                  onChange={(e) => {
                    setTier(e.target.value as typeof tier);
                    setPreview(undefined);
                  }}
                >
                  <option value="auto">按任务选择</option>
                  <option value="light">轻量</option>
                  <option value="deep">深度</option>
                </select>
              </label>
              <label>
                发送范围
                <select
                  value={scope}
                  onChange={(e) => {
                    setScope(e.target.value as Scope);
                    setPreview(undefined);
                  }}
                >
                  {attached && <option value="selection">仅选区</option>}
                  <option value="viewport">选区和可见段落</option>
                  <option value="nearby">加相邻段落与引用</option>
                </select>
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={history}
                  onChange={(e) => {
                    setHistory(e.target.checked);
                    setPreview(undefined);
                  }}
                />
                附带近期对话
              </label>
            </fieldset>
          )}
          {preview && (
            <section className="ai-preview" aria-label="发送内容预览">
              <strong>{preview.model}</strong>
              <p className="ai-address">{preview.endpoint}</p>
              <pre>{preview.system + "\n\n" + preview.prompt}</pre>
              <small>输出上限 {preview.maxOutput} Token</small>
              <div className="actions">
                <button onClick={() => void send()}>确认发送</button>
                <button onClick={() => setPreview(undefined)}>取消预览</button>
              </div>
            </section>
          )}
          {state === "thinking" && <p role="status">等待回复…</p>}
          {answer && (
            <p className="pet-answer" aria-live="polite">
              {answer}
            </p>
          )}
          {analysis && (
            <section className="ai-analysis">
              <blockquote>{analysis.originalSentence}</blockquote>
              <p>{analysis.translation}</p>
              <p>{analysis.mainStructure}</p>
              <p>{analysis.explanation}</p>
              <ul>
                {analysis.components.map((item, i) => (
                  <li key={i}>
                    <strong>{item.text}</strong> · {item.role} ·{" "}
                    {item.explanation}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {!!citations.length && (
            <div className="actions">
              {citations.map((citation) => (
                <button
                  key={citation.label}
                  onClick={() => jump(citation.anchor)}
                >
                  原文 {citation.label}
                </button>
              ))}
            </div>
          )}
          {missing && <p>部分引用无法定位。</p>}
          {usage && <small>{usage}</small>}
          {error && <p role="alert">{error}</p>}
          <footer className="actions">
            {streaming ? (
              <button onClick={requestStop} disabled={stopping}>
                {stopping ? "正在停止…" : "停止"}
              </button>
            ) : (
              configured &&
              !preview && (
                <button
                  className="primary"
                  disabled={
                    preparing ||
                    !session ||
                    (action === "ask" && !question.trim())
                  }
                  onClick={() => void prepare()}
                >
                  {preparing ? "正在准备…" : "预览发送内容"}
                </button>
              )
            )}
            {!configured && <small>请在书架设置中配置 AI 模型</small>}
          </footer>
          <details className="pet-preferences">
            <summary>伴读外观</summary>
            <label>
              <input
                type="checkbox"
                checked={prefs.small}
                onChange={(e) =>
                  void preference({ ...prefs, small: e.target.checked })
                }
              />{" "}
              缩小金毛
            </label>
            <label>
              休眠等待
              <select
                value={prefs.sleepSeconds}
                onChange={(e) =>
                  void preference({ ...prefs, sleepSeconds: +e.target.value })
                }
              >
                <option value={60}>1 分钟</option>
                <option value={120}>2 分钟</option>
                <option value={300}>5 分钟</option>
              </select>
            </label>
          </details>
        </section>
      )}
      <button
        className="pet-body"
        type="button"
        aria-expanded={expanded}
        aria-label="伴读宠物"
        disabled={suspended}
        onClick={() => (expanded ? close() : dispatch("open"))}
      >
        <img
          src={portraits[state]}
          data-state={state}
          alt=""
          width={78}
          height={78}
          draggable={false}
        />
      </button>
    </div>
  );
}
