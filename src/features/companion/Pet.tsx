import { Channel, invoke } from "@tauri-apps/api/core";
import { useEffect, useReducer, useRef, useState } from "react";
import { errorMessage } from "../../services/ipc";
import type { Anchor, SelectedText } from "../reading-tools/anchors";
import type { ReadingContext } from "./useReadingContext";
import { transition } from "./state";

type DemoEvent = { type: "delta"; text: string } | { type: "done" };
export type Feed = { text: SelectedText; anchor: Anchor | null; token: number };

export function Pet({
  context,
  feed,
  session,
  hidden,
  setHidden,
  removeFeed,
}: {
  context?: ReadingContext;
  feed?: Feed;
  session?: string;
  hidden: boolean;
  setHidden: (hidden: boolean) => void;
  removeFeed: () => void;
}) {
  const [state, dispatch] = useReducer(transition, "idle");
  const [demo, setDemo] = useState(false);
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [error, setError] = useState("");
  const [attached, setAttached] = useState<Feed>();
  const running = useRef<{
    task?: string;
    session: string;
    cancelled: boolean;
  } | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const expanded = !hidden && state !== "idle" && state !== "sleeping";
  const streaming = state === "thinking" || state === "streaming";
  function stop() {
    const job = running.current;
    if (!job) return;
    running.current = null;
    job.cancelled = true;
    if (job.task)
      void invoke("stop_pet_demo", {
        sessionId: job.session,
        taskId: job.task,
      }).catch(() => {});
  }
  function close() {
    stop();
    dispatch("close");
  }
  useEffect(() => {
    let active = true;
    void invoke<boolean>("pet_demo_available")
      .then((allowed) => {
        if (active) setDemo(allowed);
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
              onChange={(event) => setQuestion(event.target.value)}
              rows={2}
              placeholder="输入问题"
            />
          </label>
          {state === "thinking" && <p role="status">等待演示回复…</p>}
          {answer && (
            <p className="pet-answer" aria-live="polite">
              {answer}
            </p>
          )}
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
            <small>AI 模型尚未连接</small>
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
