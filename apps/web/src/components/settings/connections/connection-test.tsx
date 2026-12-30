'use client';

import { type ConnectionSettings, ConnectionSettingsSchema } from '@waggle/contracts/dtos';
import { Status, Unavailable } from '@waggle/ui';
import { useEffect, useRef, useState } from 'react';
import type { ApiClient } from '../../../lib/api-client';
import { RequestError } from '../../shared/request-error';
import { useRequest } from '../../shared/use-request';
import { ActionButton } from '../form/action-button';
import { TEST_STATUS_LABELS } from './connection-form';
import { pollTest } from './test-poll';

interface ConnectionTestProps {
  api: ApiClient;
  connection: ConnectionSettings;
  onChange: (connection: ConnectionSettings) => void;
}

/** The API only queues the test. A worker writes the result, so it is read again until it is there. */
export function ConnectionTest({ api, connection, onChange }: ConnectionTestProps) {
  const request = useRequest();
  const [message, setMessage] = useState('');
  const watching = useRef<AbortController>(undefined);
  useEffect(() => () => watching.current?.abort(), []);
  const waiting = connection.last_test_status === 'pending';
  const path = `/api/settings/connections/${connection.id}`;

  const watch = (start: boolean) =>
    request.run(async () => {
      const { signal } = (watching.current = new AbortController());
      setMessage('The test is queued. Checking for a result every 2 seconds.');
      try {
        if (start) onChange(await api.call('POST', `${path}/test`, { schema: ConnectionSettingsSchema, signal }));
        const { connection: latest, finished } = await pollTest((poll) => api.call('GET', path, { schema: ConnectionSettingsSchema, signal: poll }), signal);
        onChange(latest);
        setMessage(finished ? resultText(latest) : 'There is no result yet. The test stays queued. Check again in a few minutes.');
      } catch (error) {
        if (signal.aborted) return; // the drawer is closed, so nobody is left to tell
        setMessage('');
        throw error;
      }
    });

  return (
    <div className="settings-stack">
      <h3>Connection test</h3>
      <p><LastTest connection={connection} /></p>
      <div className="wg-actions">
        <ActionButton pending={request.pending} onClick={() => void watch(true)}>Test connection</ActionButton>
        {waiting && !request.pending ? <ActionButton pending={false} onClick={() => void watch(false)}>Check for the result</ActionButton> : null}
      </div>
      <p role="status" className="wg-secondary settings-notice">{message}</p>
      <RequestError error={request.error} />
    </div>
  );
}

export function LastTest({ connection: { last_test_status, last_error_class } }: { connection: ConnectionSettings }) {
  if (last_test_status === null) return <Unavailable reason="Never tested" />;
  const tone = { pending: 'unavailable', ok: 'measured', failed: 'error' } as const;
  return (
    <Status tone={tone[last_test_status]}>
      {TEST_STATUS_LABELS[last_test_status]}
      {last_test_status === 'failed' && last_error_class ? ` (${last_error_class})` : null}
    </Status>
  );
}

export function resultText({ last_test_status, last_error_class }: Pick<ConnectionSettings, 'last_test_status' | 'last_error_class'>): string {
  if (last_test_status === 'ok') return 'The test passed.';
  if (last_test_status === 'failed') {
    return `The test failed${last_error_class ? ` (${last_error_class})` : ''}. Check the configuration and the stored secrets.`;
  }
  return 'The test was cancelled. Start it again.';
}
