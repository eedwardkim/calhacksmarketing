'use client';

import { type ReactNode, type RefObject, useEffect, useId, useRef } from 'react';
import { Button } from './controls';

const WIDE = '(min-width: 1200px)';

interface OverlayProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
}

/** Gives the focus back to whatever had it, unless that element is gone. */
function useReturnFocus() {
  useEffect(() => {
    const opener = document.activeElement;
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);
}

function Head({ id, title, onClose, headingRef }: { id: string; title: string; onClose: () => void; headingRef: RefObject<HTMLHeadingElement | null> }) {
  return (
    <div className="wg-drawer-head">
      <h2 id={id} ref={headingRef} tabIndex={-1}>{title}</h2>
      <Button onClick={onClose}>Close</Button>
    </div>
  );
}

/**
 * The flat inspector on the right. Beside the content on a wide screen, where the page stays usable.
 * On a narrow one it covers the content, so there it is modal and nothing behind it takes the focus.
 */
export function Drawer({ title, onClose, children }: OverlayProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const id = useId();
  useReturnFocus();

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const wide = window.matchMedia(WIDE);
    const open = () => {
      if (element.open) element.close();
      if (wide.matches) element.show();
      else element.showModal();
      heading.current?.focus({ preventScroll: wide.matches });
    };
    open();
    wide.addEventListener('change', open);
    return () => {
      wide.removeEventListener('change', open);
      element.close();
    };
  }, []);

  return (
    <dialog
      ref={dialog}
      className="wg-drawer"
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={(event) => {
        // A non-modal dialog has no cancel event of its own. An open tooltip takes Escape first.
        if (event.key === 'Escape' && !event.defaultPrevented) {
          event.preventDefault();
          onClose();
        }
      }}
    >
      <Head id={id} title={title} onClose={onClose} headingRef={heading} />
      <div className="wg-drawer-body">{children}</div>
    </dialog>
  );
}

export function Modal({ title, onClose, children }: OverlayProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const id = useId();
  useReturnFocus(); // before the effect below, which moves the focus

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    heading.current?.focus();
    return () => element.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="wg-modal"
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <Head id={id} title={title} onClose={onClose} headingRef={heading} />
      <div className="wg-drawer-body">{children}</div>
    </dialog>
  );
}
