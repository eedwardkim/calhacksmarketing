'use client';

import { ProgramSettingsSchema } from '@waggle/contracts/dtos';
import { Button, Facts, formatTimestamp, Section, Status, Unavailable } from '@waggle/ui';
import { useCallback, useState } from 'react';
import { Loaded } from '../load/loaded';
import { Notice } from '../load/notice';
import { useApi, useLoad } from '../load/use-load';
import { AGE_POLICY_LABELS } from '../organization/labels';
import { ReadOnlyNote } from '../permission-required';
import { PrivacyDialog } from './privacy-dialog';
import { COOKIE_MODE_LABELS, PRIVACY_MODE_LABELS } from './privacy-form';

export function PrivacySection({ orgId, programId, canManage }: { orgId: string; programId: string; canManage: boolean }) {
  const api = useApi(orgId);
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState('');
  const program = useLoad(
    useCallback((signal: AbortSignal) => api.call('GET', `/api/programs/${programId}`, { schema: ProgramSettingsSchema, signal }), [api, programId]),
  );
  return (
    <Section title="Privacy">
      <Notice message={notice} />
      <Loaded state={program} what="privacy settings">
        {(settings) => (
          <>
            <Facts
              items={[
                ['Privacy mode', PRIVACY_MODE_LABELS[settings.privacy_mode]],
                ['Cookies', COOKIE_MODE_LABELS[settings.cookie_mode]],
                ['Audience', AGE_POLICY_LABELS[settings.audience_age_policy]],
                [
                  'Review window',
                  settings.review_window_active
                    ? <Status key="window" tone="stale">Open, contact data is locked</Status>
                    : <Status key="window" tone="unavailable">Closed</Status>,
                ],
                ['Privacy policy version', settings.privacy_policy_version ?? <Unavailable key="version" reason="Not entered" />],
                [
                  'Policy approved',
                  settings.privacy_policy_approved_at === null
                    ? <Unavailable key="approved" reason="Not entered" />
                    : formatTimestamp(settings.privacy_policy_approved_at, 'UTC'),
                ],
              ]}
            />
            {canManage ? (
              <div className="wg-actions"><Button onClick={() => setEditing(true)}>Change privacy settings</Button></div>
            ) : (
              <ReadOnlyNote roles="Only owners and admins" action="change privacy settings" />
            )}
          </>
        )}
      </Loaded>
      {editing && program.data ? (
        <PrivacyDialog
          api={api}
          program={program.data}
          onSaved={async (message) => {
            await program.reload();
            setEditing(false);
            setNotice(message);
          }}
          onClose={() => setEditing(false)}
        />
      ) : null}
    </Section>
  );
}
