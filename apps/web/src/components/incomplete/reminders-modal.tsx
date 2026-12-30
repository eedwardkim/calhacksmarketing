'use client';

import { COOLDOWN_MIN_H, REMINDER_HOLDOUT_MAX_PCT, REMINDER_MAX_PER_PROGRAM, REMINDER_MAX_RECIPIENTS } from '@waggle/contracts/constants';
import { type ReminderRequestDto, type ReminderResponseDto, ReminderResponseDtoSchema } from '@waggle/contracts/dtos';
import { Banner, Button, Check, Facts, formatCount, Modal, TextField } from '@waggle/ui';
import { type FormEvent, useState } from 'react';
import { RequestError } from '../shared/request-error';
import { useRequest } from '../shared/use-request';
import type { DialogProps } from './export-modal';
import { describeFilters, type Filters, originFilters } from './filters';

type Settings = Omit<ReminderRequestDto, 'idempotency_key' | 'dry_run'>;

/** Only what the origin accepts. A source cannot narrow a reminder, and nobody can be picked by hand. */
export function reminderSettings(form: FormData, filters: Filters): Settings {
  const text = (name: string) => String(form.get(name) ?? '').trim();
  const isFinal = form.get('is_final_deadline') === 'on';
  return {
    ...originFilters(filters),
    template_key: text('template_key'),
    campaign_key: text('campaign_key'),
    is_final_deadline: isFinal,
    holdout_percent: isFinal ? 0 : Number(text('holdout_percent')),
    max_recipients: Number(text('max_recipients')),
  };
}

const KEY_PATTERN = '[A-Za-z0-9][A-Za-z0-9_.:\\-]{0,127}';

export function RemindersModal({ api, programId, filters, stages, buckets, onClose }: DialogProps) {
  const { pending, error, run, clear } = useRequest();
  const [isFinal, setIsFinal] = useState(false);
  // The key belongs to these exact settings, so a retry after a lost answer cannot send a second email.
  const [preview, setPreview] = useState<{ settings: Settings; key: string; run: ReminderResponseDto } | null>(null);
  const [sent, setSent] = useState<ReminderResponseDto | null>(null);

  const post = (settings: Settings, key: string, isDryRun: boolean) =>
    api.call('POST', '/api/incomplete/reminders', { body: { program_id: programId, idempotency_key: key, dry_run: isDryRun, ...settings }, schema: ReminderResponseDtoSchema });
  const check = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const settings = reminderSettings(new FormData(event.currentTarget), filters);
    void run(async () => setPreview({ settings, key: crypto.randomUUID(), run: await post(settings, crypto.randomUUID(), true) }));
  };
  const send = ({ settings, key }: { settings: Settings; key: string }) => run(async () => setSent(await post(settings, key, false)));

  if (sent) {
    return (
      <Modal title="Send reminders" onClose={onClose}>
        <Outcome run={sent} />
        <div className="wg-actions"><Button onClick={onClose}>Done</Button></div>
      </Modal>
    );
  }
  return (
    <Modal title="Send reminders" onClose={onClose}>
      <form
        onSubmit={check} className="wg-form people-form"
        onChange={() => {
          setPreview(null);
          clear();
        }}
      >
        <p className="wg-wide">Goes to {describeFilters({ ...filters, source: undefined }, stages, buckets)}.</p>
        {filters.source === undefined ? null : <div className="wg-wide"><Banner tone="stale">Reminders cannot follow the source filter. People from every source get one.</Banner></div>}
        <TextField label="Template key" name="template_key" required pattern={KEY_PATTERN} mono hint="Name of an approved template at the origin. The text cannot be changed here." />
        <TextField label="Campaign key" name="campaign_key" required pattern={KEY_PATTERN} mono hint="Groups this reminder with others in the results." />
        <TextField label="Maximum recipients" name="max_recipients" type="number" required min={1} max={REMINDER_MAX_RECIPIENTS} step={1} defaultValue={200} />
        <TextField
          label="Holdout (%)" name="holdout_percent" type="number" required min={0} max={REMINDER_HOLDOUT_MAX_PCT} step={1} defaultValue={10} disabled={isFinal}
          hint={isFinal ? 'A final deadline goes to everyone, so nobody is held out.' : 'This share gets no email, to measure the effect.'}
        />
        <div className="wg-wide"><Check name="is_final_deadline" checked={isFinal} onChange={(event) => setIsFinal(event.target.checked)}>This is about a final deadline</Check></div>
        <p className="wg-secondary wg-wide">Nobody gets a second reminder within {COOLDOWN_MIN_H} hours or more than {REMINDER_MAX_PER_PROGRAM} per program.</p>
        <div className="wg-wide">
          {preview ? <Outcome run={preview.run} /> : null}
          <RequestError error={error} />
        </div>
        <div className="wg-actions wg-wide">
          <Button type="submit" variant={preview ? 'secondary' : 'primary'} disabled={pending}>{pending && !preview ? 'Checking…' : 'Preview recipients'}</Button>
          {preview && preview.run.status !== 'rejected' && preview.run.counts.queued_for_send > 0 ? (
            <Button variant="primary" disabled={pending} onClick={() => void send(preview)}>
              {pending ? 'Sending…' : `Send to ${formatCount(preview.run.counts.queued_for_send)} people`}
            </Button>
          ) : null}
          <Button disabled={pending} onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </Modal>
  );
}

const HEADLINES: Record<ReminderResponseDto['status'], { tone: 'measured' | 'estimated' | 'error'; text: string }> = {
  preview: { tone: 'estimated', text: 'Preview. Nothing has been sent.' },
  queued: { tone: 'measured', text: 'The origin has accepted the reminders and is sending them.' },
  completed: { tone: 'measured', text: 'The origin has sent the reminders.' },
  rejected: { tone: 'error', text: 'The origin refused the reminders. Nothing has been sent.' },
};

export function Outcome({ run: { status, counts, reason_code: reason } }: { run: ReminderResponseDto }) {
  const { tone, text } = HEADLINES[status];
  return (
    <>
      <Banner tone={tone} live>{text}{reason ? <> Reason: <span className="wg-mono">{reason}</span></> : null}</Banner>
      <Facts
        items={[
          ['Eligible', formatCount(counts.eligible)],
          [status === 'preview' ? 'Would get an email' : 'Queued for sending', formatCount(counts.queued_for_send)],
          ['Held out', formatCount(counts.holdout_assigned)],
          ['Skipped: cooldown', formatCount(counts.skipped_cooldown)],
          ['Skipped: reached the maximum', formatCount(counts.skipped_cap)],
          ['Skipped: opted out', formatCount(counts.skipped_opted_out)],
          ['Skipped: completed', formatCount(counts.skipped_terminal)],
        ]}
      />
    </>
  );
}
