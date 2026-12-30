'use client';

import { Button, Empty, formatCount, Section, Table, type TableColumn } from '@waggle/ui';
import { useCallback, useState } from 'react';
import { z } from 'zod';
import { ConfirmDialog } from '../form/confirm-dialog';
import { Loaded } from '../load/loaded';
import { Notice } from '../load/notice';
import { useApi, useLoad } from '../load/use-load';
import { ReadOnlyNote } from '../permission-required';
import { StageDialog } from './stage-dialog';
import { nextPosition, type Stage, STAGE_FLAGS, STAGE_KIND_LABELS, StageSchema } from './stage-form';

const StageListSchema = z.object({ items: z.array(StageSchema) });

const COLUMNS: TableColumn[] = [
  { key: 'position', label: 'Position', numeric: true },
  { key: 'stage', label: 'Stage' },
  { key: 'kind', label: 'Kind' },
  { key: 'behavior', label: 'Behavior' },
  { key: 'sections', label: 'Sections', numeric: true },
];
const ACTIONS: TableColumn = { key: 'actions', label: 'Actions', srOnly: true };

type Dialog = { kind: 'create' } | { kind: 'edit' | 'delete'; stage: Stage } | null;

export function StagesTab({ orgId, programId, canEdit }: { orgId: string; programId: string; canEdit: boolean }) {
  const api = useApi(orgId);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [notice, setNotice] = useState('');
  const list = useLoad(
    useCallback(
      async (signal: AbortSignal) => (await api.call('GET', '/api/stages', { query: { program_id: programId }, schema: StageListSchema, signal })).items,
      [api, programId],
    ),
  );

  async function finish(message: string) {
    await list.reload();
    setDialog(null);
    setNotice(message);
  }

  return (
    <Section title="Stages">
      <p className="wg-secondary">The steps people take in this program. Links, funnels and goals all use this one list.</p>
      {canEdit ? (
        <div className="wg-actions"><Button variant="primary" onClick={() => setDialog({ kind: 'create' })}>New stage</Button></div>
      ) : (
        <ReadOnlyNote roles="Only owners, admins and marketers" action="change stages" />
      )}
      <Notice message={notice} />
      <Loaded state={list} what="stages">
        {(stages) =>
          stages.length === 0 ? (
            <Empty>No stages yet. Create the first one, such as the moment a person signs up, and then the primary goal.</Empty>
          ) : (
            <Table label="Stages" columns={canEdit ? [...COLUMNS, ACTIONS] : COLUMNS}>
              {stages.map((stage) => (
                <tr key={stage.id}>
                  <td data-numeric>{stage.position}</td>
                  <th scope="row"><span className="settings-cell"><span>{stage.label}</span><span className="wg-mono">{stage.key}</span></span></th>
                  <td>{STAGE_KIND_LABELS[stage.stage_kind]}</td>
                  <td>{behaviorOf(stage)}</td>
                  <td data-numeric>{formatCount(stage.sections.length)}</td>
                  {canEdit ? (
                    <td>
                      <span className="settings-table-actions">
                        <Button onClick={() => setDialog({ kind: 'edit', stage })}>Edit<span className="wg-sr"> {stage.label}</span></Button>
                        <Button onClick={() => setDialog({ kind: 'delete', stage })}>Delete<span className="wg-sr"> {stage.label}</span></Button>
                      </span>
                    </td>
                  ) : null}
                </tr>
              ))}
            </Table>
          )
        }
      </Loaded>
      {dialog?.kind === 'create' || dialog?.kind === 'edit' ? (
        <StageDialog
          api={api}
          programId={programId}
          stage={dialog.kind === 'edit' ? dialog.stage : null}
          position={nextPosition(list.data ?? [])}
          goalTaken={(list.data ?? []).some((stage) => stage.is_primary_goal)}
          onSaved={finish}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'delete' ? (
        <ConfirmDialog
          title={`Delete stage ${dialog.stage.label}?`}
          confirmLabel="Delete stage"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            await api.call('DELETE', `/api/stages/${dialog.stage.id}`);
            await finish(`Stage ${dialog.stage.label} was deleted.`);
          }}
        >
          <p>This also deletes its sections and cannot be undone. A stage that someone has entered cannot be deleted.</p>
        </ConfirmDialog>
      ) : null}
    </Section>
  );
}

const behaviorOf = (stage: Stage): string => STAGE_FLAGS.filter(({ name }) => stage[name]).map(({ short }) => short).join(', ') || 'Standard';
