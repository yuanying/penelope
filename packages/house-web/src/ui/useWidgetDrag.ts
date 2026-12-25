import { type PointerEvent, useEffect, useRef, useState } from "react";

type Drag = { from: number; to: number; offset: number };

export function useWidgetDrag(move: (from: number, to: number) => void) {
  const [drag, setDrag] = useState<Drag>();
  const moved = useRef(false);
  const cancel = useRef<() => void>(undefined);
  useEffect(() => () => cancel.current?.(), []);

  function start(event: PointerEvent<HTMLButtonElement>, from: number) {
    if (event.button !== 0 || !event.isPrimary) return;
    moved.current = false;
    if (event.pointerType === "touch" && !(event.target as Element).closest(".widget-grip")) return;

    const button: HTMLButtonElement = event.currentTarget;
    const header = button.parentElement!;
    const list = button.closest<HTMLElement>(".widget-stack")!;
    const frames = Array.from(list.querySelectorAll(".widget-frame"));
    const origin = event.clientY;
    const grab = origin - header.getBoundingClientRect().top;
    const scroll = list.scrollTop;
    const controller = new AbortController();
    const signal = controller.signal;
    let y = origin, to = from, tick = 0;

    function track() {
      const bounds = list.getBoundingClientRect();
      const before = list.scrollTop;
      if (y < bounds.top + 32) list.scrollTop -= 9;
      else if (y > bounds.bottom - 32) list.scrollTop += 9;
      to = frames.filter((frame, i) => {
        const rect = frame.getBoundingClientRect();
        return i !== from && y > rect.top + rect.height / 2;
      }).length;
      const transform = getComputedStyle(header).transform;
      const top = header.getBoundingClientRect().top - (transform === "none" ? 0 : new DOMMatrix(transform).m42);
      const destination = Math.max(bounds.top, Math.min(y - grab, bounds.bottom - header.offsetHeight));
      setDrag({ from, to, offset: destination - top });
      if (before !== list.scrollTop) tick = requestAnimationFrame(track);
    }

    function finish(accept: boolean) {
      controller.abort();
      cancelAnimationFrame(tick);
      cancel.current = undefined;
      setDrag(undefined);
      if (!moved.current) return;
      const current = list.querySelectorAll(".widget-frame");
      if (accept && frames.length === current.length && frames.every((frame, i) => frame === current[i])) move(from, to);
      else list.scrollTop = scroll;
    }

    cancel.current = () => finish(false);
    button.setPointerCapture(event.pointerId);
    button.addEventListener("pointermove", e => {
      if (!moved.current && Math.abs(e.clientY - origin) < 6) return;
      moved.current = true;
      y = e.clientY;
      cancelAnimationFrame(tick);
      track();
    }, { signal });
    button.addEventListener("pointerup", () => finish(true), { signal });
    button.addEventListener("lostpointercapture", cancel.current, { signal });
    window.addEventListener("keydown", e => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      e.preventDefault();
      finish(false);
    }, { capture: true, signal });
  }
  return { drag, start, moved };
}
