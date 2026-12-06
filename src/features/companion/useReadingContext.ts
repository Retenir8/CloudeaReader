import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState, type RefObject } from "react";
import {
  intersectPage,
  type Anchor,
  type PageRegion,
} from "../reading-tools/anchors";

export type ReadingContext = {
  sourceRevision: string | null;
  mode: "pdf" | "reflow";
  visibleBlockIds: string[];
  visibleRegions: PageRegion[];
  currentSectionId: string | null;
  currentSection: string | null;
  selectedAnchor: Anchor | null;
  focusedAnchor: Anchor | null;
  pageIndex: number | null;
};

let sessions: Promise<unknown> = Promise.resolve();
function serialSession<T>(run: () => Promise<T>) {
  const next = sessions.then(run);
  sessions = next.catch(() => {});
  return next;
}

export function useReadingContext({
  id,
  root,
  page,
  reflow,
  indexed,
  selectedAnchor,
  enabled = true,
}: {
  id: string;
  root: RefObject<HTMLElement | null>;
  page: number;
  reflow: boolean;
  indexed: boolean;
  selectedAnchor: Anchor | null;
  enabled?: boolean;
}) {
  const [session, setSession] = useState<string>();
  const [context, setContext] = useState<ReadingContext>();
  const sequence = useRef(0);
  const previous = useRef("");
  useEffect(() => {
    if (!enabled) {
      setSession(undefined);
      setContext(undefined);
      return;
    }
    let active = true;
    let sessionId: string | undefined;
    const close = (value: string) =>
      invoke("end_reader_session", { sessionId: value }).catch(() => {});
    void serialSession(async () => {
      if (!active) return;
      const value = await invoke<string>("begin_reader_session", { id });
      sessionId = value;
      if (active) setSession(value);
      else await close(value);
    }).catch(() => {});
    return () => {
      active = false;
      const ending = sessionId;
      if (ending) void serialSession(() => close(ending));
    };
  }, [id, enabled]);

  useEffect(() => {
    const reader = root.current;
    if (!enabled || !reader || !session) return;
    const container = reader.querySelector(reflow ? ".reflow" : ".pdf-host");
    if (!container) return;
    let timer: ReturnType<typeof setTimeout>;
    let active = true;
    function update() {
      if (!container) return;
      const bounds = container.getBoundingClientRect();
      const visibleRegions: PageRegion[] = [];
      const visibleBlockIds: string[] = [];
      if (reflow) {
        for (const region of container.querySelectorAll<HTMLElement>(
          "[data-flow-page]",
        )) {
          const box = region.getBoundingClientRect();
          if (box.bottom > bounds.top && box.top < bounds.bottom) {
            visibleRegions.push({
              pageIndex: Number(region.dataset.flowPage) - 1,
              rect: { x: 0, y: 0, w: 1, h: 1 },
            });
            if (visibleRegions.length >= 12) break;
          }
        }
        for (const block of container.querySelectorAll<HTMLElement>(
          "[data-block]",
        )) {
          const rect = block.getBoundingClientRect();
          if (
            rect.top < bounds.bottom &&
            rect.bottom > bounds.top &&
            block.dataset.block
          ) {
            visibleBlockIds.push(block.dataset.block);
            if (visibleBlockIds.length >= 48) break;
          }
        }
      } else {
        for (
          let i = Math.max(1, page - 6);
          i <= page + 6 && visibleRegions.length < 12;
          i++
        ) {
          const node = container.querySelector(`[data-page-number="${i}"]`);
          if (!node) continue;
          const rect = intersectPage(bounds, node.getBoundingClientRect());
          if (rect) visibleRegions.push({ pageIndex: i - 1, rect });
        }
      }
      if (!visibleRegions.length) return;
      const viewport = {
        mode: reflow ? "reflow" : "pdf",
        visibleRegions,
        visibleBlockIds,
        selectedAnchor,
      };
      const signature = JSON.stringify(
        [session, indexed, viewport],
        (_, value: unknown) =>
          typeof value === "number" ? Math.round(value * 1000) / 1000 : value,
      );
      if (signature === previous.current) return;
      previous.current = signature;
      const request = ++sequence.current;
      void invoke<ReadingContext>("sync_reader_context", {
        sessionId: session,
        viewport,
        sequence: request,
      })
        .then((data) => {
          if (active && request === sequence.current) setContext(data);
        })
        .catch(() => {
          if (request === sequence.current) previous.current = "";
        });
    }
    function schedule() {
      clearTimeout(timer);
      timer = setTimeout(update, 250);
    }
    container.addEventListener("scroll", schedule, { passive: true });
    const dom = new MutationObserver(schedule);
    dom.observe(container, { childList: true, subtree: true });
    const resize = new ResizeObserver(schedule);
    resize.observe(container);
    schedule();
    return () => {
      active = false;
      clearTimeout(timer);
      dom.disconnect();
      resize.disconnect();
      container.removeEventListener("scroll", schedule);
    };
  }, [page, root, session, reflow, indexed, selectedAnchor, enabled]);
  return enabled
    ? { session, context }
    : { session: undefined, context: undefined };
}
