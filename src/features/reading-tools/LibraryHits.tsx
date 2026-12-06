import { useEffect, useState } from "react";
import { errorMessage } from "../../services/ipc";
import type { Anchor } from "./anchors";
import { startSearch, type SearchField, type SearchHit } from "./search";

const pageSize = 8;
type Page = { hits: SearchHit[]; more: boolean };

export function LibraryHits({
  id,
  query,
  field,
  preview,
  open,
}: {
  id: string;
  query: string;
  field: SearchField;
  preview: SearchHit[];
  open: (anchor: Anchor) => void;
}) {
  const [offset, setOffset] = useState<number>();
  const [page, setPage] = useState<Page>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (offset === undefined) return;
    let live = true;
    setPage(undefined);
    setError("");
    const request = startSearch<Page>("search_document_hits", {
      query: { id, query, field, offset },
    });
    void request.result
      .then((result) => {
        if (live) setPage(result);
      })
      .catch((error) => {
        if (live) setError(errorMessage(error));
      });
    return () => {
      live = false;
      request.cancel();
    };
  }, [id, query, field, offset]);

  const records = offset === undefined ? preview : (page?.hits ?? []);
  return (
    <div className="library-hits">
      {records.map((hit, index) => {
        const text = Array.from(hit.text);
        return (
          <div className="library-search-hit" key={index}>
            <span>
              {{ metadata: "题录", body: "正文", note: "批注" }[hit.section]}
              {hit.pageIndex === null ? "" : ` · 第 ${hit.pageIndex + 1} 页`}
              {hit.confidence !== null && hit.confidence < 0.55
                ? " · 低置信度"
                : ""}
            </span>
            <p>
              {text.slice(0, hit.start).join("")}
              <mark>{text.slice(hit.start, hit.end).join("")}</mark>
              {text.slice(hit.end).join("")}
            </p>
            {hit.anchor && (
              <button
                className="quiet"
                onClick={() => hit.anchor && open(hit.anchor)}
              >
                定位原文 ↗
              </button>
            )}
          </div>
        );
      })}
      {offset === undefined ? (
        <button className="quiet" onClick={() => setOffset(0)}>
          查看文献内命中
        </button>
      ) : (
        <div className="library-index-status">
          <button className="quiet" onClick={() => setOffset(undefined)}>
            收起命中
          </button>
          {error ? (
            <span role="status">{error}</span>
          ) : !page ? (
            <span role="status">正在加载…</span>
          ) : (
            <>
              {offset > 0 && (
                <button
                  className="quiet"
                  onClick={() => setOffset(offset - pageSize)}
                >
                  上一组命中
                </button>
              )}
              {page.more && (
                <button
                  className="quiet"
                  onClick={() => setOffset(offset + pageSize)}
                >
                  下一组命中
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
