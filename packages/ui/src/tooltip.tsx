'use client';

import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react';

const GAP = 4;
const EDGE = 8;

/**
 * Extra explanation on hover and on focus. Escape dismisses it without moving the focus, and the pointer
 * may travel onto it (SC 1.4.13). It sits in the top layer, so a scrolling table cannot clip it.
 */
export function Tooltip({ content, children }: { content: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const bubble = useRef<HTMLSpanElement>(null);
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined);
  const id = useId();

  const enter = useCallback(() => {
    clearTimeout(leaving.current);
    setOpen(true);
  }, []);
  // The gap between trigger and bubble must not close it on the way over.
  const leave = useCallback(() => {
    leaving.current = setTimeout(() => {
      if (document.activeElement !== trigger.current) setOpen(false);
    }, 150);
  }, []);
  useEffect(() => () => clearTimeout(leaving.current), []);

  useEffect(() => {
    const [button, popup] = [trigger.current, bubble.current];
    if (!open || !button || !popup) return;
    popup.showPopover();
    const place = () => {
      const anchor = button.getBoundingClientRect();
      const size = popup.getBoundingClientRect();
      const below = anchor.bottom + GAP + size.height <= window.innerHeight - EDGE;
      popup.style.top = `${Math.max(EDGE, below ? anchor.bottom + GAP : anchor.top - GAP - size.height)}px`;
      popup.style.left = `${Math.max(EDGE, Math.min(anchor.left, window.innerWidth - size.width - EDGE))}px`;
    };
    place();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault(); // the drawer around it stays open
      event.stopPropagation();
      setOpen(false);
    };
    // Capture, so it runs before any dialog hears the key.
    document.addEventListener('keydown', onKeyDown, true);
    // Follows its trigger: the focus itself scrolls a trigger into view, which must not close it again.
    document.addEventListener('scroll', place, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('scroll', place, true);
      if (popup.isConnected) popup.hidePopover();
    };
  }, [open]);

  return (
    <span onPointerEnter={enter} onPointerLeave={leave}>
      <button ref={trigger} type="button" className="wg-tooltip-trigger" aria-describedby={id} onFocus={enter} onBlur={() => setOpen(false)} onClick={enter}>
        {children}
      </button>
      <span ref={bubble} id={id} role="tooltip" popover="manual" className="wg-tooltip">{content}</span>
    </span>
  );
}
