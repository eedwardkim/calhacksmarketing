'use client';

import { INCOMPLETE_EXPORT_MAX_ROWS, INCOMPLETE_EXPORT_ORG_DAILY_MAX, INCOMPLETE_EXPORT_USER_DAILY_MAX } from '@waggle/contracts/constants';
import { Banner, Button, Modal, TextAreaField } from '@waggle/ui';
import { type FormEvent, useState } from 'react';
import type { ApiClient } from '../../lib/api-client';
import { RequestError } from '../shared/request-error';
import { useRequest } from '../shared/use-request';
import { describeFilters, type Filters, listBody } from './filters';
import type { StageOption } from './load';

export interface DialogProps {
  api: ApiClient;
  programId: string;
  filters: Filters;
  stages: readonly StageOption[];
  buckets: readonly { key: string; name: string }[];
  onClose: () => void;
}

const REASON_MIN = 10;

export function ExportModal({ api, programId, filters, stages, buckets, onClose }: DialogProps) {
  const { pending, error, run } = useRequest();
  const [isPartial, setIsPartial] = useState<boolean | null>(null);

  const download = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get('reason') ?? '');
    void run(async () => {
      const response = await api.raw('POST', '/api/incomplete/export', { body: listBody(programId, filters, { reason }) });
      save(await response.blob(), filenameOf(response));
      setIsPartial(response.headers.get('x-waggle-partial') === 'true');
    });
  };

  if (isPartial !== null) {
    return (
      <Modal title="Export CSV" onClose={onClose}>
        {isPartial ? <Banner tone="stale" live>The file was downloaded, but it does not cover everyone. Narrow the filters to get the rest.</Banner> : <Banner tone="measured" live>The file was downloaded.</Banner>}
        <p className="wg-secondary">It holds contact data. Delete it when you are done.</p>
        <div className="wg-actions"><Button onClick={onClose}>Done</Button></div>
      </Modal>
    );
  }
  return (
    <Modal title="Export CSV" onClose={onClose}>
      <form onSubmit={download} className="wg-form people-form">
        <p className="wg-wide">Exports {describeFilters(filters, stages, buckets)}.</p>
        <p className="wg-secondary wg-wide">
          At most {INCOMPLETE_EXPORT_MAX_ROWS} people per file, {INCOMPLETE_EXPORT_USER_DAILY_MAX} files per person and {INCOMPLETE_EXPORT_ORG_DAILY_MAX} per organization in 24 hours.
        </p>
        <TextAreaField label="Reason" name="reason" required minLength={REASON_MIN} maxLength={500} wide hint="At least 10 characters, without contact data. It goes into the audit log and into the file." />
        <div className="wg-wide"><RequestError error={error} /></div>
        <div className="wg-actions wg-wide">
          <Button type="submit" variant="primary" disabled={pending}>{pending ? 'Exporting…' : 'Download CSV'}</Button>
          <Button disabled={pending} onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </Modal>
  );
}

const filenameOf = (response: Response): string => /filename="([^"]+)"/.exec(response.headers.get('content-disposition') ?? '')?.[1] ?? 'incomplete.csv';

/** The route needs a JSON body, which a plain link or form cannot send. */
function save(file: Blob, name: string): void {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}
