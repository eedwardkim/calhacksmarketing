'use client';

import { INCOMPLETE_EXPORT_MAX_ROWS, INCOMPLETE_EXPORT_ORG_DAILY_MAX, INCOMPLETE_EXPORT_USER_DAILY_MAX } from '@waggle/contracts/constants';
import { Banner, Button, Modal, TextAreaField } from '@waggle/ui';
import { type FormEvent, useState } from 'react';
import { createApiClient } from '../../lib/api-client';
import { saveFile } from '../shared/download';
import { RequestError } from '../shared/request-error';
import { useRequest } from '../shared/use-request';

export interface SealExportProps {
  orgId: string;
  programId: string;
  /** Why there is nothing to export, or null when there is. */
  unavailable: string | null;
}

const LABEL = 'Export sealed CSV';
const NOTE_ID = 'seal-export-note';

export function SealExport({ orgId, programId, unavailable }: SealExportProps) {
  const [isOpen, setIsOpen] = useState(false);
  if (unavailable !== null) {
    return (
      <div className="wg-actions">
        <Button aria-disabled="true" aria-describedby={NOTE_ID}>{LABEL}</Button>
        <span id={NOTE_ID} className="wg-secondary">{unavailable}</span>
      </div>
    );
  }
  return (
    <div className="wg-actions">
      <Button onClick={() => setIsOpen(true)}>{LABEL}</Button>
      {isOpen ? <SealExportModal orgId={orgId} programId={programId} onClose={() => setIsOpen(false)} /> : null}
    </div>
  );
}

function SealExportModal({ orgId, programId, onClose }: Omit<SealExportProps, 'unavailable'> & { onClose: () => void }) {
  const { pending, error, run } = useRequest();
  const [isPartial, setIsPartial] = useState<boolean | null>(null);

  const download = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get('reason') ?? '');
    void run(async () => {
      const response = await createApiClient(orgId).raw('POST', `/api/programs/${programId}/cycle-seal/export`, { body: { reason } });
      await saveFile(response, 'cycle-seal.csv');
      setIsPartial(response.headers.get('x-waggle-partial') === 'true');
    });
  };

  if (isPartial !== null) {
    return (
      <Modal title={LABEL} onClose={onClose}>
        {isPartial ? (
          <Banner tone="stale" live>The file was downloaded, but it does not hold every sealed value. Its first line says how many are in it.</Banner>
        ) : (
          <Banner tone="measured" live>The file was downloaded.</Banner>
        )}
        <div className="wg-actions"><Button onClick={onClose}>Done</Button></div>
      </Modal>
    );
  }
  return (
    <Modal title={LABEL} onClose={onClose}>
      <form onSubmit={download} className="wg-form">
        <p className="wg-secondary wg-wide">
          Values that were withheld or never entered stay empty. At most {INCOMPLETE_EXPORT_MAX_ROWS} values per file, {INCOMPLETE_EXPORT_USER_DAILY_MAX} files
          per person and {INCOMPLETE_EXPORT_ORG_DAILY_MAX} per organization in 24 hours.
        </p>
        <TextAreaField label="Reason" name="reason" required minLength={10} maxLength={500} wide hint="At least 10 characters, without contact data. It goes into the file." />
        <div className="wg-wide"><RequestError error={error} /></div>
        <div className="wg-actions wg-wide">
          <Button type="submit" variant="primary" disabled={pending}>{pending ? 'Exporting…' : 'Download CSV'}</Button>
          <Button disabled={pending} onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </Modal>
  );
}
