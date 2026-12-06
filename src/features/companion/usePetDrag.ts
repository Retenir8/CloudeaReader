import { useRef, useState, type CSSProperties, type PointerEvent } from "react";

export type PetPosition = { x: number; y: number };
type Drag = {
  pointer: number;
  startX: number;
  startY: number;
  offsetX: number;
  offsetY: number;
  position?: PetPosition;
};
const clamp = (n: number) => Math.max(0, Math.min(1, n));

export function usePetDrag(
  position: PetPosition | null,
  save: (position: PetPosition) => void,
) {
  const [moving, setMoving] = useState<PetPosition>();
  const drag = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  function start(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || !event.isPrimary || drag.current) return;
    suppressClick.current = false;
    const bounds = event.currentTarget.getBoundingClientRect();
    drag.current = {
      pointer: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      offsetX: event.clientX - bounds.x,
      offsetY: event.clientY - bounds.y,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function move(event: PointerEvent<HTMLButtonElement>) {
    const next = drag.current;
    if (
      !next ||
      next.pointer !== event.pointerId ||
      (!next.position &&
        Math.hypot(event.clientX - next.startX, event.clientY - next.startY) <
          6)
    )
      return;
    const { offsetWidth, offsetHeight } = event.currentTarget;
    const pane = event.currentTarget
      .closest(".reading")
      ?.getBoundingClientRect();
    next.position = {
      x: clamp(
        (event.clientX - (pane?.left ?? 0) - next.offsetX - 12) /
          Math.max(1, (pane?.width ?? innerWidth) - offsetWidth - 24),
      ),
      y: clamp(
        (event.clientY - (pane?.top ?? 0) - next.offsetY - 72) /
          Math.max(1, (pane?.height ?? innerHeight) - offsetHeight - 84),
      ),
    };
    suppressClick.current = true;
    setMoving(next.position);
  }
  function finish(event: PointerEvent<HTMLButtonElement>, commit: boolean) {
    const next = drag.current;
    if (!next || next.pointer !== event.pointerId) return;
    drag.current = null;
    if (commit && next.position) save(next.position);
    setMoving(undefined);
  }
  const current = moving ?? position;
  return {
    style: current
      ? ({ "--pet-x": current.x, "--pet-y": current.y } as CSSProperties)
      : undefined,
    placed: !!current,
    below: !!current && current.y < 0.5,
    moving: !!moving,
    suppressClick,
    start,
    move,
    complete: (event: PointerEvent<HTMLButtonElement>) => finish(event, true),
    cancel: (event: PointerEvent<HTMLButtonElement>) => finish(event, false),
  };
}
