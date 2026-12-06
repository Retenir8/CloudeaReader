import { useEffect, useEffectEvent, type RefObject } from "react";

export function useWheelZoom(
  root: RefObject<HTMLElement | null>,
  zoom: (scale: number, origin: [number, number]) => boolean,
) {
  const apply = useEffectEvent(zoom);
  useEffect(() => {
    const reader = root.current;
    if (!reader) return;
    let frame = 0;
    let total = 0;
    let last = 0;
    let origin: [number, number] = [0, 0];
    function wheel(event: WheelEvent) {
      if (
        !event.ctrlKey ||
        !event.deltaY ||
        !(event.target instanceof Element) ||
        !event.target.closest(".pdf-host,.reflow") ||
        event.target.closest("button,input,textarea,select,.reading-popover")
      )
        return;
      event.preventDefault();
      if (event.timeStamp - last > 160) total = 0;
      last = event.timeStamp;
      const unit =
        event.deltaMode === 1
          ? 16
          : event.deltaMode === 2
            ? reader!.clientHeight
            : 1;
      total += event.deltaY * unit;
      origin = [event.clientX, event.clientY];
      if (frame) return;
      frame = requestAnimationFrame(() => {
        const delta = Math.min(240, Math.max(-240, total));
        total = 0;
        frame = 0;
        if (!apply(Math.exp(-delta * 0.0018), origin)) total = delta;
      });
    }
    reader.addEventListener("wheel", wheel, { passive: false });
    return () => {
      cancelAnimationFrame(frame);
      reader.removeEventListener("wheel", wheel);
    };
  }, [root]);
}
