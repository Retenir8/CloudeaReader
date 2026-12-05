import { Channel, invoke } from "@tauri-apps/api/core";
import { useEffect, useReducer, useRef, useState } from "react";
import { errorMessage } from "../../services/ipc";
import type { Anchor, SelectedText } from "../reading-tools/anchors";
import type { ReadingContext } from "./useReadingContext";
import { transition } from "./state";
import type { Action, AiEvent, Citation, Preview, Scope, Sentence } from "./ai";
import type { Tier } from "./ModelSettings";

type DemoEvent = { type: "delta"; text: string } | { type: "done" };
type Running = {
  task?: string;
  session: string;
  cancelled: boolean;
  remote?: boolean;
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
}: {
  context?: ReadingContext;
  feed?: Feed;
  session?: string;
  hidden: boolean;
  setHidden: (hidden: boolean) => void;
  removeFeed: () => void;
  jump: (anchor: Anchor) => void;
}) {
  const [state, dispatch] = useReducer(transition, "idle");
  const [demo, setDemo] = useState(false);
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
  const expanded = !hidden && state !== "idle" && state !== "sleeping";
  const streaming = state === "thinking" || state === "streaming";
  function stop() {
    const job = running.current;
    if (!job) return;
    running.current = null;
    job.cancelled = true;
    if (job.task)
      void invoke(job.remote ? "cancel_ai" : "stop_pet_demo", {
        sessionId: job.session,
        [job.remote ? "requestId" : "taskId"]: job.task,
      }).catch(() => {});
  }
  function close() {
    stop();
    previewRequest.current++;
    setPreparing(false);
    setPreview(undefined);
    dispatch("close");
  }
  useEffect(() => {
    let active = true;
    void invoke<boolean>("pet_demo_available")
      .then((allowed) => {
        if (active) setDemo(allowed);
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
      timer = setTimeout(() => dispatch("sleep"), 60000);
    };
    const key = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "j") {
        event.preventDefault();
        if (expanded) close();
        else {
          setHidden(false);
          dispatch("open");
        }
      } else if (event.key === "Escape" && expanded) {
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
  }, [expanded, setHidden]);

  async function demonstrate() {
    if (!session || running.current) return;
    const job: { task?: string; session: string; cancelled: boolean } = {
      cancelled: false,
      session,
    };
    running.current = job;
    setAnswer("");
    setError("");
    dispatch("send");
    const events = new Channel<DemoEvent>();
    events.onmessage = (event) => {
      if (running.current !== job) return;
      if (event.type === "delta") {
        dispatch("delta");
        setAnswer((previous) => previous + event.text);
      } else {
        running.current = null;
        dispatch("done");
      }
    };
    try {
      job.task = await invoke<string>("start_pet_demo", {
        sessionId: session,
        events,
      });
      if (job.cancelled)
        void invoke("stop_pet_demo", {
          sessionId: job.session,
          taskId: job.task,
        }).catch(() => {});
    } catch (e) {
      if (running.current === job) {
        running.current = null;
        setError(errorMessage(e));
        dispatch("error");
      }
    }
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
      if (request === previewRequest.current) setError(errorMessage(error));
    } finally {
      if (request === previewRequest.current) setPreparing(false);
    }
  }
  async function send() {
    if (!session || !preview || running.current) return;
    const job: Running = {
      cancelled: false,
      session,
      remote: true,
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
    dispatch("send");
    const events = new Channel<AiEvent>();
    events.onmessage = (event) => {
      if (running.current !== job) return;
      if (event.type === "delta") {
        dispatch("delta");
        setAnswer((text) => text + event.text);
      }
      if (event.type === "usage")
        setUsage(
          `输入 ${event.inputTokens} · 输出 ${event.outputTokens} Token`,
        );
      if (event.type === "completed") {
        running.current = null;
        setAnswer(event.answer);
        setCitations(event.citations);
        setAnalysis(event.analysis);
        setMissing(event.missing);
        dispatch("done");
      }
      if (event.type === "cancelled" || event.type === "error") {
        running.current = null;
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
        setError(errorMessage(error));
        dispatch("error");
      }
    }
  }
  if (hidden) return null;
  const page = attached?.text.pageIndex ?? context?.pageIndex;
  return (
    <div
      className="companion"
      data-pet-state={state}
      data-viewport-blocks={context?.visibleBlockIds.length ?? 0}
    >
      {expanded && (
        <section
          className="reading-popover pet-bubble"
          aria-label="伴读宠物对话"
        >
          <header className="actions">
            <strong>伴读宠物</strong>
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
              disabled={streaming}
              onChange={(event) => {
                setQuestion(event.target.value);
                setPreview(undefined);
              }}
              rows={2}
              placeholder="输入问题"
            />
          </label>
          {configured && (
            <fieldset className="ai-choices" disabled={streaming}>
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
              <button
                onClick={() => {
                  stop();
                  dispatch("cancel");
                }}
              >
                停止
              </button>
            ) : configured ? (
              !preview && (
                <button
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
            ) : (
              demo && (
                <button
                  disabled={!session}
                  onClick={
                    state === "listening"
                      ? () => void demonstrate()
                      : () => {
                          dispatch("open");
                          setAnswer("");
                          setError("");
                        }
                  }
                >
                  {state === "listening" ? "演示回复" : "继续提问"}
                </button>
              )
            )}
            {!configured && <small>请在书架设置中配置 AI 模型</small>}
          </footer>
        </section>
      )}
      <button
        className="pet-body"
        type="button"
        aria-expanded={expanded}
        aria-label="伴读宠物"
        onClick={() => (expanded ? close() : dispatch("open"))}
      >
        <svg aria-hidden="true" viewBox="0 0 54 54">
          <path
            d="M10 25Q6 10 13 9Q18 9 21 18Q27 15 33 18Q37 9 42 9Q49 11 44 26Q48 32 44 39Q39 47 27 47Q15 47 10 39Q6 32 10 25Z"
            fill="var(--pet-fill)"
            stroke="currentColor"
            strokeWidth="1.7"
          />
          <g className="pet-eyes" fill="currentColor">
            {state === "sleeping" ? (
              <path
                d="M15 32q4 4 8 0m8 0q4 4 8 0"
                stroke="currentColor"
                strokeWidth="1.4"
                fill="none"
              />
            ) : (
              <>
                <ellipse cx="19" cy="32" rx="1.9" ry="2.4" />
                <ellipse cx="35" cy="32" rx="1.9" ry="2.4" />
              </>
            )}
          </g>
          <path
            d={state === "error" ? "M24 39q3-3 6 0" : "M24 37q3 4 6 0"}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
          {state === "thinking" && (
            <path
              d="M23 7h8m-4-4v8"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
            />
          )}
        </svg>
      </button>
    </div>
  );
}
