import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { errorMessage } from "../../services/ipc";

type Stats = {
  days: { day: string; activeMs: number }[];
  activeMs: number;
  documents: number;
  words: number;
  idleSeconds: number;
};
type Detail = {
  visitedPages: number;
  totalPages: number;
  activeMs: number;
  sections: {
    title: string;
    pageIndex: number;
    pages: number;
    visited: number;
  }[];
  difficulty: {
    score: number;
    vocabulary: number;
    syntax: number;
    formula: number;
    words: number;
    minutes: number;
    wordsPerMinute: number;
    indexedPages: number;
  } | null;
};
function duration(ms: number) {
  if (!ms) return "0 分钟";
  if (ms < 60000) return Math.floor(ms / 1000) + " 秒";
  if (ms < 3600000) return Math.floor(ms / 60000) + " 分钟";
  return (ms / 3600000).toFixed(1) + " 小时";
}
export function Statistics() {
  const [stats, setStats] = useState<Stats>();
  const [status, setStatus] = useState("正在读取本机记录…");
  useEffect(() => {
    void invoke<Stats>("reading_statistics")
      .then((result) => {
        setStats(result);
        setStatus("");
      })
      .catch((error) => setStatus(errorMessage(error)));
  }, []);
  async function change(seconds: number) {
    try {
      await invoke("set_reading_idle", { seconds });
      setStats((stats) => stats && { ...stats, idleSeconds: seconds });
      setStatus("已保存");
    } catch (e) {
      setStatus(errorMessage(e));
    }
  }
  return (
    <section className="statistics">
      {status && <p role="status">{status}</p>}
      {stats && (
        <>
          <dl className="stats-totals">
            <div>
              <dt>累计阅读</dt>
              <dd>{duration(stats.activeMs)}</dd>
            </div>
            <div>
              <dt>读过的在库文献</dt>
              <dd>{stats.documents}</dd>
            </div>
            <div>
              <dt>收藏术语</dt>
              <dd>{stats.words}</dd>
            </div>
          </dl>
          <h3>最近 84 天</h3>
          <div
            className="reading-heatmap"
            role="img"
            aria-label="最近 84 天阅读热力图"
          >
            {stats.days.map(({ day, activeMs }) => {
              const level = !activeMs
                ? 0
                : activeMs < 5 * 60000
                  ? 1
                  : activeMs < 15 * 60000
                    ? 2
                    : activeMs < 45 * 60000
                      ? 3
                      : 4;
              return (
                <span
                  key={day}
                  className={`heat-${level}`}
                  title={`${day} · ${duration(activeMs)}`}
                />
              );
            })}
          </div>
          <p>阅读日期按记录当时的本地日期保存。</p>
          <label>
            空闲暂停
            <select
              value={stats.idleSeconds}
              onChange={(event) => void change(Number(event.target.value))}
            >
              {[30, 60, 120, 300, 600, 900].map((seconds) => (
                <option key={seconds} value={seconds}>
                  {seconds < 60 ? `${seconds} 秒` : `${seconds / 60} 分钟`}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
    </section>
  );
}

export function ReadingDetail({
  id,
  jump,
}: {
  id: string;
  jump: (page: number) => void;
}) {
  const [detail, setDetail] = useState<Detail>();
  const [status, setStatus] = useState("");
  async function load() {
    try {
      setStatus("正在计算…");
      setDetail(await invoke<Detail>("reading_detail", { id }));
      setStatus("");
    } catch (e) {
      setStatus(errorMessage(e));
    }
  }
  return (
    <section className="reading-detail">
      <button onClick={() => void load()} disabled={status === "正在计算…"}>
        阅读统计与难度
      </button>
      {status && <p role="status">{status}</p>}
      {detail && (
        <>
          <p>
            已阅读 {detail.visitedPages} / {detail.totalPages} 页 ·{" "}
            {duration(detail.activeMs)}
          </p>
          {detail.difficulty ? (
            <>
              <p>
                <strong>难度 {detail.difficulty.score} / 100</strong> · 预计{" "}
                {detail.difficulty.minutes} 分钟
              </p>
              <small>
                词汇 {detail.difficulty.vocabulary} · 句法{" "}
                {detail.difficulty.syntax} · 公式 {detail.difficulty.formula}
              </small>
              <p>
                基于 {detail.difficulty.indexedPages} 页可解析正文 ·{" "}
                {detail.difficulty.words} 词 · 估算速度{" "}
                {detail.difficulty.wordsPerMinute} 词/分钟
              </p>
            </>
          ) : (
            <p>可解析正文不足，暂无法估算难度。</p>
          )}
          {!!detail.sections.length && (
            <ul>
              {detail.sections.map((section) => (
                <li key={section.pageIndex}>
                  <button onClick={() => jump(section.pageIndex + 1)}>
                    {section.title}
                  </button>
                  <small>
                    {" "}
                    {section.visited} / {section.pages} 页
                  </small>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
