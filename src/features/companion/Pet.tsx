import { Channel, invoke } from "@tauri-apps/api/core";
import {
  useEffect,
  useImperativeHandle,
  useEffectEvent,
  useReducer,
  useRef,
  useState,
  type Ref,
} from "react";
import { errorMessage } from "../../services/ipc";
import { matchesShortcut } from "../settings/shortcuts";
import { usePetDrag, type PetPosition } from "./usePetDrag";
import type { Anchor, SelectedText } from "../reading-tools/anchors";
import type { ReadingContext } from "./useReadingContext";
import { transition } from "./state";
import { portraits } from "./artwork";
import type {
  Action,
  AiEvent,
  ImageFeed,
  Preview,
  Scope,
  Skill,
  SkillId,
  Turn,
} from "./ai";
import { SkillAnswer } from "./SkillAnswer";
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
  imageFeed,
  session,
  hidden,
  setHidden,
  removeFeed,
  removeImage,
  jump,
  onExpanded,
  suspended,
  closeRef,
  shortcut,
  openReport,
}: {
  context?: ReadingContext;
  feed?: Feed;
  imageFeed?: ImageFeed;
  session?: string;
  hidden: boolean;
  setHidden: (hidden: boolean) => void;
  removeFeed: () => void;
  removeImage: () => void;
  jump: (anchor: Anchor) => void;
  onExpanded: (open: boolean) => void;
  suspended: boolean;
  closeRef: Ref<() => void>;
  shortcut: string;
  openReport: () => void;
}) {
  const [state, dispatch] = useReducer(transition, "idle");
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [prefs, setPrefs] = useState({
    small: false,
    sleepSeconds: 60,
    position: null as PetPosition | null,
  });
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [error, setError] = useState("");
  const [attached, setAttached] = useState<Feed>();
  const [image, setImage] = useState<ImageFeed>();
  const [includeImage, setIncludeImage] = useState(false);
  const [skill, setSkill] = useState<SkillId>();
  const [skills, setSkills] = useState<Skill[]>([]);
  const [showSkills, setShowSkills] = useState(false);
  const [action, setAction] = useState<Action>("ask");
  const [scope, setScope] = useState<Scope>("viewport");
  const [tier, setTier] = useState<Tier | "auto">("auto");
  const [history, setHistory] = useState(false);
  const [configured, setConfigured] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const [preparing, setPreparing] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [usage, setUsage] = useState("");
  const previewRequest = useRef(0);
  const running = useRef<Running | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const messages = useRef<HTMLDivElement>(null);
  const preferenceWrites = useRef(Promise.resolve());
  const drag = usePetDrag(prefs.position, (position) =>
    preference({ ...prefs, position }),
  );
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
    if (!session) return;
    let active = true;
    void invoke<Turn[]>("get_ai_conversation", { sessionId: session })
      .then((saved) => {
        if (!active) return;
        setTurns((current) =>
          [
            ...saved.filter(
              (turn) => !current.some((item) => item.id === turn.id),
            ),
            ...current,
          ].slice(-30),
        );
      })
      .catch((error) => {
        if (active) setHistoryError(errorMessage(error));
      });
    return () => {
      active = false;
    };
  }, [session]);
  useEffect(() => {
    const el = messages.current;
    if (el && !showHistory) el.scrollTop = el.scrollHeight;
  }, [answer, expanded, showHistory, turns]);
  useEffect(() => {
    if (!feed) return;
    stop();
    previewRequest.current++;
    setPreparing(false);
    setSending(false);
    setStopping(false);
    setAttached(feed);
    setImage(undefined);
    setIncludeImage(false);
    setScope("selection");
    setPreview(undefined);
    setAnswer("");
    setError("");
    dispatch("open");
  }, [feed]);
  useEffect(() => {
    if (!imageFeed) return;
    stop();
    previewRequest.current++;
    setPreparing(false);
    setSending(false);
    setStopping(false);
    setAttached(undefined);
    setImage(imageFeed);
    setIncludeImage(false);
    setSkill("figureReading");
    setScope(imageFeed.anchor ? "selection" : "viewport");
    setPreview(undefined);
    setAnswer("");
    setError("");
    dispatch("open");
  }, [imageFeed]);
  useEffect(() => {
    if (!showSkills || skills.length) return;
    let live = true;
    void invoke<Skill[]>("list_reading_skills")
      .then((result) => {
        if (live) setSkills(result);
      })
      .catch((error) => {
        if (live) setError(errorMessage(error));
      });
    return () => {
      live = false;
    };
  }, [showSkills, skills.length]);
  useEffect(() => {
    if (expanded) input.current?.focus({ preventScroll: true });
  }, [expanded]);
  useEffect(() => {
    if (hidden) close();
  }, [hidden]);
  const panelKey = useEffectEvent((event: KeyboardEvent) => {
    if (suspended || event.defaultPrevented || event.repeat) return;
    if (matchesShortcut(event, shortcut)) {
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
  });
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const awake = () => {
      dispatch("wake");
      clearTimeout(timer);
      timer = setTimeout(() => dispatch("sleep"), prefs.sleepSeconds * 1000);
    };
    const key = (event: KeyboardEvent) => panelKey(event);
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
  }, [prefs.sleepSeconds]);

  function preference(value: typeof prefs) {
    setPrefs(value);
    preferenceWrites.current = preferenceWrites.current
      .then(() => invoke<void>("set_pet_preferences", { preferences: value }))
      .catch((e) => setError(errorMessage(e)));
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
          action: skill ? "ask" : action,
          scope,
          tier: tier === "auto" ? null : tier,
          selection:
            (skill === "figureReading" && image?.anchor) || attached?.anchor,
          skill,
          picture:
            skill === "figureReading" && image
              ? { pageIndex: image.image.pageIndex, region: image.image.region }
              : undefined,
          image:
            skill === "figureReading" && includeImage
              ? image?.image
              : undefined,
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
        setAnswer("");
        setTurns((current) =>
          [
            ...current.filter((item) => item.id !== event.turn.id),
            event.turn,
          ].slice(-30),
        );
        if (!event.saved) setHistoryError("本次回复未能写入本地对话记录");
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
      style={drag.style}
      data-placed={drag.placed}
      data-bubble-below={drag.below}
      data-dragging={drag.moving}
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
          {skill === "figureReading" && image && (
            <div className="pet-attachment">
              {image.anchor && <blockquote>{image.anchor.quote}</blockquote>}
              <div className="actions">
                <small>第 {image.image.pageIndex + 1} 页 · 局部图像</small>
                <button
                  className="quiet"
                  disabled={preparing || streaming}
                  onClick={() => {
                    setImage(undefined);
                    removeImage();
                    setIncludeImage(false);
                    setScope("viewport");
                    setPreview(undefined);
                  }}
                >
                  移除图像
                </button>
              </div>
              <label>
                <input
                  type="checkbox"
                  checked={includeImage}
                  disabled={preparing || streaming}
                  onChange={(event) => {
                    setIncludeImage(event.target.checked);
                    setPreview(undefined);
                  }}
                />
                随本次请求发送此图像
              </label>
            </div>
          )}
          {(turns.length > 0 || streaming || answer) && (
            <div className="pet-thread">
              {!!turns.length && (
                <button
                  className="quiet"
                  aria-expanded={showHistory}
                  onClick={() => setShowHistory(!showHistory)}
                >
                  {showHistory
                    ? "收起对话记录"
                    : `对话记录 · ${turns.length} 轮`}
                </button>
              )}
              <div
                className="pet-messages"
                ref={messages}
                aria-label="金毛对话记录"
              >
                {(showHistory ? turns : streaming ? [] : turns.slice(-1)).map(
                  (turn) => (
                    <ConversationTurn key={turn.id} turn={turn} jump={jump} />
                  ),
                )}
                {state === "thinking" && <p role="status">等待回复…</p>}
                {state === "streaming" && skill && !answer && (
                  <p role="status">正在接收技能结果…</p>
                )}
                {answer && (
                  <p className="pet-answer" aria-live="polite">
                    {answer}
                  </p>
                )}
              </div>
            </div>
          )}
          {historyError && <p role="status">{historyError}</p>}
          <div className="pet-skills">
            <div className="actions">
              <button
                className="quiet"
                aria-expanded={showSkills}
                disabled={preparing || streaming}
                onClick={() => setShowSkills(!showSkills)}
              >
                学术阅读技能
              </button>
              {skill && (
                <button
                  className="quiet"
                  disabled={preparing || streaming}
                  onClick={() => {
                    setSkill(undefined);
                    setIncludeImage(false);
                    setScope(attached ? "selection" : "viewport");
                    setPreview(undefined);
                  }}
                >
                  返回问答
                </button>
              )}
            </div>
            {showSkills && (
              <div className="skill-grid" aria-label="选择学术技能">
                {skills.map((item) => (
                  <button
                    key={item.id}
                    aria-pressed={skill === item.id}
                    disabled={preparing || streaming}
                    onClick={() => {
                      setSkill(item.id);
                      setIncludeImage(false);
                      setScope(
                        attached ||
                          (item.id === "figureReading" && image?.anchor)
                          ? "selection"
                          : "viewport",
                      );
                      setPreview(undefined);
                      setShowSkills(false);
                    }}
                  >
                    {item.title}
                  </button>
                ))}
              </div>
            )}
            {!configured && skill && (
              <p className="skill-current">
                {skills.find((item) => item.id === skill)?.title ?? "图表解读"}
              </p>
            )}
            <button
              className="quiet"
              disabled={preparing || streaming || !session}
              onClick={openReport}
            >
              单篇论文精读报告
            </button>
          </div>
          <label>
            {skill ? "补充要求（可选）" : "你的问题"}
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
              {skill ? (
                <p className="skill-current">
                  {skills.find((item) => item.id === skill)?.title ??
                    "图表解读"}
                </p>
              ) : (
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
              )}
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
                  {(attached ||
                    (skill === "figureReading" && image?.anchor)) && (
                    <option value="selection">仅选区或图注</option>
                  )}
                  <option value="viewport">选区和可见段落</option>
                  {!skill && <option value="nearby">加相邻段落与引用</option>}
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
              {preview.image ? (
                <figure className="ai-image-preview">
                  <img
                    alt="本次将发送的 PDF 局部图像"
                    src={preview.image.dataUrl}
                  />
                  <figcaption>
                    第 {preview.image.pageIndex + 1} 页 · {preview.image.width}{" "}
                    × {preview.image.height} · JPEG
                  </figcaption>
                </figure>
              ) : (
                skill === "figureReading" && <p>本次仅发送图注或文字。</p>
              )}
              {skill === "figureReading" && includeImage && !preview.image && (
                <small>当前模型配置未启用图像输入。</small>
              )}
              <pre>{preview.system + "\n\n" + preview.prompt}</pre>
              <small>输出上限 {preview.maxOutput} Token</small>
              <div className="actions">
                <button onClick={() => void send()}>确认发送</button>
                <button onClick={() => setPreview(undefined)}>取消预览</button>
              </div>
            </section>
          )}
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
                    (!skill && action === "ask" && !question.trim())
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
            {prefs.position && (
              <button
                className="quiet"
                onClick={() => preference({ ...prefs, position: null })}
              >
                恢复金毛默认位置
              </button>
            )}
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
        title="点击展开伴读，拖动移动位置"
        disabled={suspended}
        onPointerDown={drag.start}
        onPointerMove={drag.move}
        onPointerUp={drag.complete}
        onPointerCancel={drag.cancel}
        onLostPointerCapture={drag.cancel}
        onClick={(event) => {
          if (event.detail && drag.suppressClick.current) {
            drag.suppressClick.current = false;
            return;
          }
          if (expanded) close();
          else dispatch("open");
        }}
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

function ConversationTurn({
  turn,
  jump,
}: {
  turn: Turn;
  jump: (anchor: Anchor) => void;
}) {
  const { analysis, citations, skill } = turn;
  return (
    <article className="pet-turn">
      {turn.question && <p className="pet-question">{turn.question}</p>}
      {skill && <SkillAnswer result={skill} />}
      {turn.answer && !skill?.structured && (
        <p className="pet-answer">{turn.answer}</p>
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
                <strong>{item.text}</strong> · {item.role} · {item.explanation}
              </li>
            ))}
          </ul>
        </section>
      )}
      {!!citations.length && (
        <div className="actions">
          {citations.map((citation) => (
            <button
              className="quiet"
              key={citation.label}
              onClick={() => jump(citation.anchor)}
            >
              原文 {citation.label}
            </button>
          ))}
        </div>
      )}
      {turn.missing && <small>部分引用无法定位。</small>}
    </article>
  );
}
