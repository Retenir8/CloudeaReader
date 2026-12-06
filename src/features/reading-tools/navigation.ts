import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { PDFLinkService } from "pdfjs-dist/web/pdf_viewer.mjs";
import type { FlowPosition } from "../reflow-reader/Reflow";
import type { Anchor } from "./anchors";
import { errorMessage } from "../../services/ipc";

export type Position = {
  pageIndex: number;
  top: number;
  left: number;
  zoom: string;
  theme: "paper" | "green" | "dark";
};

export type Snapshot = {
  pdf: Position;
  flow?: FlowPosition;
  flowFont?: number;
};
export type Location = { label: string; at: number; point?: Snapshot };
type History = { entries: Location[]; cursor: number };
export type FindDraft = {
  open: boolean;
  query: string;
  options: { caseSensitive: boolean; entireWord: boolean };
};
export type ReaderView = {
  point?: Snapshot;
  history?: History;
  search?: FindDraft;
  draft?: boolean;
};

export type Bookmark = {
  id: string;
  documentId: string;
  name: string;
  position: Position;
  anchor: Anchor | null;
  needsReview: boolean;
  available: boolean;
  createdAt: string;
  updatedAt: string;
};

export type ExtractedOutline = {
  title: string;
  level: number;
  anchor: Anchor;
  confidence: number;
};
export type PdfDestination = Parameters<PDFLinkService["goToDestination"]>[0];
export type OutlineItem = {
  title: string;
  level: number;
  pageIndex: number;
  destination?: PdfDestination;
  anchor?: Anchor;
};

export async function pdfOutline(pdf: PDFDocumentProxy) {
  const outline = await pdf.getOutline();
  const items: OutlineItem[] = [];
  let inspected = 0;
  async function append(
    nodes: Awaited<ReturnType<typeof pdf.getOutline>>,
    level: number,
  ) {
    if (level > 12) return;
    for (const node of nodes) {
      if (++inspected > 600) return;
      const dest =
        typeof node.dest === "string"
          ? await pdf.getDestination(node.dest).catch(() => null)
          : node.dest;
      const ref = dest?.[0] as unknown;
      const page =
        typeof ref === "number"
          ? ref
          : ref &&
              typeof ref === "object" &&
              "num" in ref &&
              "gen" in ref &&
              typeof ref.num === "number" &&
              typeof ref.gen === "number"
            ? await pdf
                .getPageIndex({ num: ref.num, gen: ref.gen })
                .catch(() => -1)
            : -1;
      const title = node.title.trim();
      if (
        dest &&
        title &&
        Number.isInteger(page) &&
        page >= 0 &&
        page < pdf.numPages
      )
        items.push({ title, level, pageIndex: page, destination: dest });
      await append(node.items, level + 1);
    }
  }
  if (outline) await append(outline, 1);
  return items;
}

const writes = new Map<string, Promise<void>>();

export function useNavigationHistory(document: string, tab?: ReaderView) {
  const [view, setView] = useState<History>(
    () => tab?.history ?? { entries: [], cursor: 0 },
  );
  const current = useRef(view);
  const [keep, setKeep] = useState<boolean>();
  const enabled = useRef(false);
  const [error, setError] = useState("");
  function persist(history: History | null) {
    const next = (writes.get(document) ?? Promise.resolve())
      .then(() =>
        invoke<void>("save_navigation_history", { document, history }),
      )
      .catch((error) => setError(errorMessage(error)));
    writes.set(document, next);
    void next.then(() => {
      if (writes.get(document) === next) writes.delete(document);
    });
  }
  useEffect(() => {
    let active = true;
    void (writes.get(document) ?? Promise.resolve())
      .then(() =>
        invoke<{ keep: boolean; history: History }>("get_navigation_history", {
          document,
        }),
      )
      .then(({ keep, history }) => {
        if (!active) return;
        enabled.current = keep;
        setKeep(keep);
        if (!current.current.entries.length) {
          current.current = history;
          setView(history);
        }
      })
      .catch((error) => {
        if (active) {
          setKeep(false);
          setError(errorMessage(error));
        }
      });
    return () => {
      active = false;
    };
  }, [document]);
  function changeKeep(value: boolean) {
    enabled.current = value;
    setKeep(value);
    setError("");
    persist(value ? current.current : null);
  }
  function set(history: History) {
    current.current = history;
    setView(history);
    if (tab) tab.history = history;
    if (enabled.current) persist(history);
  }
  function remember(
    before: Snapshot | undefined,
    label: string,
    destination?: Snapshot,
  ) {
    if (!before) return;
    const { entries, cursor } = current.current;
    const at = Date.now();
    const active = entries[cursor] ?? {
      label: `第 ${before.pdf.pageIndex + 1} 页`,
      at,
    };
    const kept = entries.slice(Math.max(0, cursor - 98), cursor);
    const title = Array.from(label.replace(/\s+/g, " ").trim())
      .slice(0, 120)
      .join("");
    kept.push(
      { ...active, point: before },
      { label: title || "跳转阅读位置", point: destination, at },
    );
    set({ entries: kept, cursor: kept.length - 1 });
  }
  function restore(index: number, before?: Snapshot) {
    const { entries, cursor } = current.current;
    const target = entries[index]?.point;
    if (!target || index === cursor) return;
    const next = entries.slice();
    if (before) next[cursor] = { ...next[cursor], point: before };
    set({ entries: next, cursor: index });
    return target;
  }
  return { ...view, remember, restore, keep, changeKeep, error };
}
