'use client';

import { useEffect, useRef } from 'react';

/** Says what a finished action did. */
export function Notice({ message }: { message: string }) {
  const element = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    // The button that started a deletion is gone with its row, and the focus with it.
    if (message !== '' && document.activeElement === document.body) element.current?.focus();
  }, [message]);
  return <p ref={element} role="status" tabIndex={-1} className="settings-notice">{message}</p>;
}
