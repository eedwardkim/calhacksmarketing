'use client';

import { Button, Modal } from '@waggle/ui';
import type { ReactNode } from 'react';
import { RequestError } from '../../shared/request-error';
import { useRequest } from '../../shared/use-request';
import { ActionButton } from './action-button';

interface ConfirmDialogProps {
  /** Names the thing, such as: Delete stage Signed up? */
  title: string;
  confirmLabel: string;
  onConfirm: () => Promise<void>;
  onClose: () => void;
  /** What happens then. */
  children: ReactNode;
}

export function ConfirmDialog({ title, confirmLabel, onConfirm, onClose, children }: ConfirmDialogProps) {
  const { pending, error, run } = useRequest();
  return (
    <Modal title={title} onClose={onClose}>
      <div className="settings-dialog">
        {children}
        <RequestError error={error} />
        <div className="wg-actions">
          <ActionButton variant="danger" pending={pending} onClick={() => void run(onConfirm)}>{confirmLabel}</ActionButton>
          <Button onClick={onClose}>Cancel</Button>
        </div>
      </div>
    </Modal>
  );
}
