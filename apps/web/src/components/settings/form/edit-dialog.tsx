'use client';

import { Banner, Button, Modal } from '@waggle/ui';
import { type ReactNode, useEffect, useRef } from 'react';
import { RequestError } from '../../shared/request-error';
import { ActionButton } from './action-button';
import type { FormState } from './use-form';

interface EditDialogProps<Values> {
  title: string;
  form: FormState<Values>;
  submitLabel: string;
  onSubmit: () => Promise<void>;
  onClose: () => void;
  /** The API asks for a sign-in of the last five minutes. Said first, because signing in empties the form. */
  freshSignIn?: boolean;
  children: ReactNode;
}

export function EditDialog<Values>({ title, form, submitLabel, onSubmit, onClose, freshSignIn = false, children }: EditDialogProps<Values>) {
  const element = useRef<HTMLFormElement>(null);
  useEffect(() => {
    element.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [form.errors]);

  return (
    <Modal title={title} onClose={onClose}>
      <form
        ref={element}
        className="wg-form settings-dialog"
        onSubmit={(event) => {
          event.preventDefault();
          void onSubmit();
        }}
      >
        {freshSignIn ? <p className="wg-wide wg-hint">Saving needs a sign-in from the last 5 minutes.</p> : null}
        {children}
        <div className="wg-wide settings-messages">
          {form.problem ? <Banner tone="error" live>{form.problem}</Banner> : null}
          <RequestError error={form.request.error} />
        </div>
        <div className="wg-wide wg-actions">
          <ActionButton type="submit" variant="primary" pending={form.request.pending}>{submitLabel}</ActionButton>
          <Button onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </Modal>
  );
}
