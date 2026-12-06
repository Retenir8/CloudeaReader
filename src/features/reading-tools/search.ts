import { invoke } from "@tauri-apps/api/core";
import type { LibraryPage } from "../library/api";
import type { Anchor } from "./anchors";

export type SearchField = "all" | "metadata" | "body" | "note";
export type SearchFilter = { folderId: string; tagIds: string[] };
export type SearchCoverage = {
  indexed: number;
  partial: number;
  noText: number;
  pending: number;
};
export type SearchHit = {
  section: Exclude<SearchField, "all">;
  text: string;
  start: number;
  end: number;
  anchor: Anchor | null;
  pageIndex: number | null;
  confidence: number | null;
};
export type SearchLibraryPage = LibraryPage & {
  hits?: Record<string, SearchHit[]>;
  coverage?: SearchCoverage;
};
export type SearchDocumentResults = {
  hits: SearchHit[];
  coverage: SearchCoverage;
  truncated: boolean;
};
export type SearchIndexEvent =
  | { type: "progress"; processed: number; failed: number; stage: string }
  | { type: "finished"; processed: number; failed: number }
  | { type: "failed"; error: { code: string; message: string } };

export function startSearch<T>(
  command: "search_library" | "search_document" | "search_document_hits",
  args: Record<string, unknown>,
) {
  const requestId = crypto.randomUUID();
  let complete = false;
  return {
    result: invoke<T>(command, { ...args, requestId }).finally(() => {
      complete = true;
    }),
    cancel: () => {
      if (!complete)
        void invoke("cancel_search", { token: requestId }).catch(() => {});
    },
  };
}

export function searchCoverageText(coverage: SearchCoverage) {
  return [
    `${coverage.indexed} 篇已建立全文索引`,
    coverage.partial ? `${coverage.partial} 篇部分页面可搜索` : "",
    coverage.noText ? `${coverage.noText} 篇缺少可靠文本层` : "",
    coverage.pending ? `${coverage.pending} 篇待索引` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
