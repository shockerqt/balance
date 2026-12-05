import { useEffect, useRef, type MouseEvent, type PointerEvent } from 'react';

export function usePressSelection(onSelect: () => void, onActivate?: () => void) {
  const gesture = useRef<{ x: number; y: number; timer: number } | null>(null);
  const held = useRef(false);

  const stop = () => {
    if (gesture.current) window.clearTimeout(gesture.current.timer);
    gesture.current = null;
  };

  useEffect(() => () => {
    if (gesture.current) window.clearTimeout(gesture.current.timer);
  }, []);

  return {
    onPointerDown(event: PointerEvent<HTMLButtonElement>) {
      if (!event.isPrimary || event.button !== 0) return;
      stop();
      held.current = false;
      gesture.current = {
        x: event.clientX,
        y: event.clientY,
        timer: window.setTimeout(() => {
          gesture.current = null;
          held.current = true;
          onSelect();
        }, 500),
      };
    },
    onPointerMove(event: PointerEvent<HTMLButtonElement>) {
      const start = gesture.current;
      if (start && Math.hypot(start.x - event.clientX, start.y - event.clientY) > 10) stop();
    },
    onPointerUp: stop,
    onPointerCancel: stop,
    onPointerLeave: stop,
    onContextMenu(event: MouseEvent<HTMLButtonElement>) {
      if (gesture.current || held.current) event.preventDefault();
    },
    onClick(event: MouseEvent<HTMLButtonElement>) {
      if (!held.current || event.detail === 0) onActivate?.();
      held.current = false;
    },
  };
}
