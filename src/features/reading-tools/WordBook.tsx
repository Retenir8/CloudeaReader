import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { errorMessage } from "../../services/ipc";
import type { Anchor } from "./anchors";

type Details = { mastery: number; tags: string[]; note: string };
type Entry = {
  id: string;
  word: string;
  details: Details;
  sources: { title: string | null; quote: string; anchor: Anchor | null }[];
};

export function WordBook({ open }: { open: (anchor: Anchor) => void }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [query, setQuery] = useState("");
  const [mastery, setMastery] = useState("");
  const [status, setStatus] = useState("正在加载…");
  const [editing, setEditing] = useState<string>();
  function load() {
    void invoke<Entry[]>("list_words")
      .then((items) => {
        setEntries(items);
        setStatus("");
      })
      .catch((e) => setStatus(errorMessage(e)));
  }
  useEffect(load, []);
  const text = query.trim().toLowerCase();
  const matches = entries.filter(
    ({ word, details }) =>
      (!mastery || details.mastery === Number(mastery)) &&
      [word, ...details.tags, details.note].some((value) =>
        value.toLowerCase().includes(text),
      ),
  );
  return (
    <div className="word-book">
      <div className="word-filters">
        <input
          type="search"
          aria-label="搜索生词"
          placeholder="搜索单词、标签或笔记"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <select
          aria-label="熟练度筛选"
          value={mastery}
          onChange={(event) => setMastery(event.target.value)}
        >
          <option value="">全部熟练度</option>
          <option value="0">生疏</option>
          <option value="1">熟悉</option>
          <option value="2">已掌握</option>
        </select>
      </div>
      {status && <p role="status">{status}</p>}
      {!status && !matches.length && (
        <p>{text || mastery ? "没有匹配的生词" : "尚无生词记录"}</p>
      )}
      {matches.map((item) => (
        <section key={item.id} className="word-entry">
          <header>
            <strong>{item.word}</strong>
            <span>
              {["生疏", "熟悉", "已掌握"][item.details.mastery]}{" "}
              {item.details.tags.join(" · ")}
            </span>
          </header>
          {item.details.note && <p>{item.details.note}</p>}
          {item.sources.map((source, index) => (
            <div key={index} className="word-source">
              <blockquote>{source.quote}</blockquote>
              {source.anchor ? (
                <button
                  onClick={() => {
                    if (source.anchor) open(source.anchor);
                  }}
                >
                  {source.title ?? "定位原文"}
                </button>
              ) : (
                <small>
                  {source.title ? "该条来源缺少定位信息" : "原文已移除"}
                </small>
              )}
            </div>
          ))}
          {editing === item.id ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const data = new FormData(e.currentTarget);
                void invoke("edit_word", {
                  id: item.id,
                  details: {
                    mastery: Number(data.get("mastery")),
                    tags: String(data.get("tags")).split(/[,，]/),
                    note: String(data.get("note")),
                  },
                })
                  .then(() => {
                    setEditing(undefined);
                    load();
                  })
                  .catch((error) => setStatus(errorMessage(error)));
              }}
            >
              <label>
                熟练度
                <select name="mastery" defaultValue={item.details.mastery}>
                  <option value="0">生疏</option>
                  <option value="1">熟悉</option>
                  <option value="2">已掌握</option>
                </select>
              </label>
              <label>
                标签
                <input
                  name="tags"
                  defaultValue={item.details.tags.join(", ")}
                />
              </label>
              <label>
                笔记
                <textarea
                  name="note"
                  maxLength={2000}
                  defaultValue={item.details.note}
                />
              </label>
              <div className="actions">
                <button type="submit">保存</button>
                <button type="button" onClick={() => setEditing(undefined)}>
                  取消
                </button>
              </div>
            </form>
          ) : (
            <div className="actions">
              <button onClick={() => setEditing(item.id)}>编辑</button>
              <button
                onClick={() => {
                  if (window.confirm("删除这个生词和它的来源记录？"))
                    void invoke("delete_word", { id: item.id })
                      .then(load)
                      .catch((error) => setStatus(errorMessage(error)));
                }}
              >
                删除
              </button>
            </div>
          )}
        </section>
      ))}
    </div>
  );
}
