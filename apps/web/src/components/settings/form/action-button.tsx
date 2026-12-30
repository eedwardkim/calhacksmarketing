'use client';

import { Button } from '@waggle/ui';
import type { ComponentProps } from 'react';

/** Keeps the focus while it works, which `disabled` would lose. useRequest ignores a second click. */
export function ActionButton({ pending, ...rest }: ComponentProps<typeof Button> & { pending: boolean }) {
  return (
    <>
      <Button aria-disabled={pending || undefined} {...rest} />
      <span role="status" className="wg-sr">{pending ? 'Working…' : ''}</span>
    </>
  );
}
