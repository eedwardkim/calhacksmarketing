'use client';

import { Banner, Button, Modal, SelectField, TextAreaField, TextField } from '@waggle/ui';
import { type FormEvent, useState } from 'react';
import { createApiClient } from '../../lib/api-client';
import { RequestError } from '../shared/request-error';
import { useRequest } from '../shared/use-request';
import type { LinkTargets } from './load';

interface LinkFormProps {
  orgId: string;
  programId: string;
  targets: LinkTargets;
  /** Set to give a hand-tagged link a placement. Fields the label did not reveal are asked for. */
  utm: { source: string; medium: string } | null;
  isPromotion: boolean;
  onClose: () => void;
  onChanged: () => void;
}

/** Body of POST /api/links and of POST /api/links/promote-utm. */
export function linkBody(programId: string, form: FormData, isPromotion: boolean): Record<string, unknown> {
  const text = (name: string) => String(form.get(name) ?? '').trim();
  const destinationId = text('destination_id');
  const publishedForm = text('published_form');
  return {
    program_id: programId,
    source_bucket_id: text('source_bucket_id'),
    label: text('label'),
    destination_id: destinationId,
    published_form: publishedForm,
    // A direct link has no redirect of ours, so it needs neither a host nor a schedule.
    ...(publishedForm === 'direct' ? {} : { host_id: text('host_id'), schedule_json: { open: { destination_id: destinationId } } }),
    ...(text('angle_tag_id') ? { angle_tag_id: text('angle_tag_id') } : {}),
    ...(text('format_tag_id') ? { format_tag_id: text('format_tag_id') } : {}),
    ...(text('manual_note') ? { manual_note: text('manual_note') } : {}),
    ...(isPromotion ? { utm_source: text('utm_source'), utm_medium: text('utm_medium') } : {}),
  };
}

/** Creative tags. A program without tags is not asked for them. */
const TAG_FIELDS = [
  { dimension: 'angle', name: 'angle_tag_id', label: 'Angle (optional)' },
  { dimension: 'format', name: 'format_tag_id', label: 'Format (optional)' },
] as const;

const idOf = (answer: unknown): string | null => {
  const link = typeof answer === 'object' && answer !== null && 'link' in answer ? answer.link : answer;
  return typeof link === 'object' && link !== null && 'id' in link && typeof link.id === 'string' ? link.id : null;
};

function missingTarget({ buckets, destinations, hosts }: LinkTargets): string | null {
  if (buckets.length === 0) return 'This program has no source bucket yet.';
  if (destinations.length === 0) return 'This organization has no approved destination yet.';
  // Direct links need no host of ours.
  return hosts.length === 0 && !destinations.some(({ supportsDirect }) => supportsDirect) ? 'This organization has no active host for short links yet.' : null;
}

export function LinkForm({ orgId, programId, targets, utm, isPromotion, onClose, onChanged }: LinkFormProps) {
  const api = createApiClient(orgId);
  const { pending, error, run } = useRequest();
  const [savedId, setSavedId] = useState<string | null>(null);
  const [destinationId, setDestinationId] = useState(targets.destinations[0]?.id ?? '');
  const hasHost = targets.hosts.length > 0;
  const firstForm = hasHost ? 'wrapped' : 'direct';
  const [publishedForm, setPublishedForm] = useState(firstForm);
  const supportsDirect = targets.destinations.find(({ id }) => id === destinationId)?.supportsDirect ?? false;
  const forms = [
    ...(hasHost ? [{ value: 'wrapped', label: 'Short link' }] : []),
    ...(supportsDirect ? [{ value: 'direct', label: 'Direct link' }] : []),
    ...(hasHost && supportsDirect ? [{ value: 'both', label: 'Short and direct link' }] : []),
  ];

  /** The new destination may not accept the form chosen for the old one. */
  const chooseDestination = (id: string) => {
    setDestinationId(id);
    setPublishedForm(firstForm);
  };
  const publish = (id: string) => api.call('POST', `/api/links/${id}/publish`, { body: {} });
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const body = linkBody(programId, new FormData(event.currentTarget), isPromotion);
    void run(async () => {
      const id = idOf(await api.call('POST', isPromotion ? '/api/links/promote-utm' : '/api/links', { body }));
      onChanged();
      if (body.published_form !== 'direct' && id) {
        setSavedId(id);
        await publish(id);
      }
      onClose();
    });
  };

  const title = isPromotion ? 'Promote to placement' : 'New link';
  const missing = missingTarget(targets);
  if (missing) return <Modal title={title} onClose={onClose}><p className="wg-secondary">{missing}</p></Modal>;
  if (savedId) {
    return (
      <Modal title={title} onClose={onClose}>
        {pending ? <p role="status">Publishing the short link…</p> : <Banner tone="stale">The link is saved, but the edge does not serve it yet.</Banner>}
        <RequestError error={error} />
        <div className="wg-actions">
          <Button disabled={pending} onClick={() => void run(async () => { await publish(savedId); onClose(); })}>Publish again</Button>
        </div>
      </Modal>
    );
  }
  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={save} className="wg-form links-form">
        {isPromotion ? (
          <>
            <p className="wg-secondary wg-wide">From now on, visits with this tag pair count for the new link. Earlier visits stay under Unregistered link.</p>
            <TextField label="utm_source" name="utm_source" defaultValue={utm?.source} required maxLength={128} mono />
            <TextField label="utm_medium" name="utm_medium" defaultValue={utm?.medium} required maxLength={128} mono />
          </>
        ) : null}
        <TextField label="Label" name="label" required maxLength={200} wide />
        <SelectField label="Source bucket" name="source_bucket_id" required options={targets.buckets.map(({ id, name }) => ({ value: id, label: name }))} />
        <SelectField
          label="Destination" name="destination_id" required value={destinationId} onChange={(event) => chooseDestination(event.target.value)}
          options={targets.destinations.map(({ id, name }) => ({ value: id, label: name }))}
        />
        <SelectField
          label="Published as" name="published_form" required value={publishedForm} onChange={(event) => setPublishedForm(event.target.value)}
          hint={supportsDirect ? 'A direct link skips our redirect, so its clicks count when they arrive at the site.' : 'This destination does not accept direct links.'}
          options={forms}
        />
        {publishedForm === 'direct' ? null : (
          <SelectField label="Host" name="host_id" required options={targets.hosts.map(({ id, hostname }) => ({ value: id, label: hostname }))} />
        )}
        {TAG_FIELDS.map(({ dimension, name, label }) => {
          const tags = targets.tags.filter((tag) => tag.dimension === dimension);
          return tags.length === 0 ? null : (
            <SelectField key={name} label={label} name={name} options={[{ value: '', label: 'None' }, ...tags.map((tag) => ({ value: tag.id, label: tag.label }))]} />
          );
        })}
        <TextAreaField label="Manual note (shown as unverified)" name="manual_note" maxLength={2000} wide />
        <div className="wg-wide"><RequestError error={error} /></div>
        <div className="wg-actions wg-wide">
          <Button type="submit" variant="primary" disabled={pending}>{pending ? 'Saving…' : isPromotion ? 'Promote' : 'Create link'}</Button>
          <Button disabled={pending} onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </Modal>
  );
}
