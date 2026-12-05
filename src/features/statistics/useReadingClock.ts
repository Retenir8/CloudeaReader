import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef } from "react";

export function useReadingClock(
  sessionId: string | undefined,
  page: number,
  ready: boolean,
) {
  const pageIndex = useRef(page - 1);
  useEffect(() => {
    pageIndex.current = page - 1;
  }, [page]);
  useEffect(() => {
    if (!sessionId || !ready) return;
    let lastActivity = performance.now();
    let sending = false;
    const activity = () => {
      lastActivity = performance.now();
    };
    const tick = () => {
      if (sending) return;
      sending = true;
      void invoke("reading_tick", {
        sessionId,
        page: pageIndex.current,
        visible: document.visibilityState === "visible" && document.hasFocus(),
        idleMs: Math.floor(performance.now() - lastActivity),
      })
        .catch(() => {})
        .finally(() => {
          sending = false;
        });
    };
    const events = ["pointermove", "wheel", "keydown", "pointerdown"] as const;
    events.forEach((event) =>
      window.addEventListener(event, activity, { passive: true }),
    );
    const focus = () => {
      activity();
      tick();
    };
    window.addEventListener("focus", focus);
    window.addEventListener("blur", tick);
    document.addEventListener("visibilitychange", tick);
    const interval = setInterval(tick, 5000);
    tick();
    return () => {
      clearInterval(interval);
      events.forEach((event) => window.removeEventListener(event, activity));
      window.removeEventListener("focus", focus);
      window.removeEventListener("blur", tick);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [sessionId, ready]);
}
