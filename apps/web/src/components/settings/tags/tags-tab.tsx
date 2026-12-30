'use client';

import { TAG_DIMENSIONS, type TagDimension } from '@waggle/contracts/enums';
import { Button, Empty, Section, Status, Table, type TableColumn } from '@waggle/ui';
import { useCallback, useState } from 'react';
import { z } from 'zod';
import { ConfirmDialog } from '../form/confirm-dialog';
import { Loaded } from '../load/loaded';
import { Notice } from '../load/notice';
import { useApi, useLoad } from '../load/use-load';
import { ReadOnlyNote } from '../permission-required';
import { CreateTagDialog, EditTagDialog } from './tag-dialogs';
import { type Tag, TAG_STATUS_LABELS, TagSchema } from './tag-form';

const TagListSchema = z.object({ items: z.array(TagSchema) });

const DIMENSIONS: Readonly<Record<TagDimension, { title: string; purpose: string }>> = {
  angle: { title: 'Angle tags', purpose: 'What a link says: the message or the reason to act.' },
  format: { title: 'Format tags', purpose: 'What a link looks like: a poster, a short video or a post.' },
};

const COLUMNS: TableColumn[] = [{ key: 'label', label: 'Tag' }, { key: 'slug', label: 'Slug' }, { key: 'status', label: 'Status' }];
const ACTIONS: TableColumn = { key: 'actions', label: 'Actions', srOnly: true };

type Dialog = { kind: 'create'; dimension: TagDimension } | { kind: 'edit' | 'delete'; tag: Tag } | null;

export function TagsTab({ orgId, programId, canEdit }: { orgId: string; programId: string; canEdit: boolean }) {
  const api = useApi(orgId);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [notice, setNotice] = useState('');
  const list = useLoad(
    useCallback(
      async (signal: AbortSignal) => (await api.call('GET', '/api/tags', { query: { program_id: programId }, schema: TagListSchema, signal })).items,
      [api, programId],
    ),
  );

  async function finish(message: string) {
    await list.reload();
    setDialog(null);
    setNotice(message);
  }

  return (
    <>
      {canEdit ? null : <ReadOnlyNote roles="Only owners, admins and marketers" action="change tags" />}
      <Notice message={notice} />
      <Loaded state={list} what="tags">
        {(tags) =>
          TAG_DIMENSIONS.map((dimension) => {
            const own = tags.filter((tag) => tag.dimension === dimension);
            const { title, purpose } = DIMENSIONS[dimension];
            return (
              <Section key={dimension} title={title}>
                <p className="wg-secondary">{purpose}</p>
                {canEdit ? (
                  <div className="wg-actions"><Button onClick={() => setDialog({ kind: 'create', dimension })}>New {dimension} tag</Button></div>
                ) : null}
                {own.length === 0 ? (
                  <Empty>No {dimension} tags yet. Create one to compare links by {dimension}.</Empty>
                ) : (
                  <Table label={title} columns={canEdit ? [...COLUMNS, ACTIONS] : COLUMNS}>
                    {own.map((tag) => (
                      <tr key={tag.id}>
                        <th scope="row">{tag.label}</th>
                        <td className="wg-mono">{tag.slug}</td>
                        <td><Status tone={tag.status === 'active' ? 'measured' : 'unavailable'}>{TAG_STATUS_LABELS[tag.status]}</Status></td>
                        {canEdit ? (
                          <td>
                            <span className="settings-table-actions">
                              <Button onClick={() => setDialog({ kind: 'edit', tag })}>Edit<span className="wg-sr"> {tag.label}</span></Button>
                              <Button onClick={() => setDialog({ kind: 'delete', tag })}>Delete<span className="wg-sr"> {tag.label}</span></Button>
                            </span>
                          </td>
                        ) : null}
                      </tr>
                    ))}
                  </Table>
                )}
              </Section>
            );
          })
        }
      </Loaded>
      {dialog?.kind === 'create' ? (
        <CreateTagDialog api={api} programId={programId} dimension={dialog.dimension} onSaved={finish} onClose={() => setDialog(null)} />
      ) : null}
      {dialog?.kind === 'edit' ? <EditTagDialog api={api} tag={dialog.tag} onSaved={finish} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === 'delete' ? (
        <ConfirmDialog
          title={`Delete tag ${dialog.tag.label}?`}
          confirmLabel="Delete tag"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            await api.call('DELETE', `/api/tags/${dialog.tag.id}`);
            await finish(`Tag ${dialog.tag.label} was deleted.`);
          }}
        >
          <p>This cannot be undone. A tag that a link uses cannot be deleted. Deprecate it instead.</p>
        </ConfirmDialog>
      ) : null}
    </>
  );
}
