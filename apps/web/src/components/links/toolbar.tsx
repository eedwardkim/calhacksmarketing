import { Button, SelectField, TabLinks } from '@waggle/ui';
import { programHref } from '../shell/hrefs';
import type { CostBasis, TouchView } from './model';

interface ToolbarProps {
  programId: string;
  orgParam: string | null;
  clicks: string;
  goals: readonly { stage_key: string; label: string }[];
  goal: string | null;
  view: TouchView;
  basis: CostBasis;
  groups: readonly string[];
  group: string | null;
}

/** A plain GET form: every choice is part of the address, and nothing changes before "Apply". */
export function LinksToolbar({ programId, orgParam, clicks, goals, goal, view, basis, groups, group }: ToolbarProps) {
  const groupHref = (name: string | null) => programHref(programId, 'links', orgParam, { goal, view, cost: basis, group: name });
  return (
    <>
      <div className="app-toolbar">
        <p className="links-clicks" data-top-bar="clicks">{clicks}</p>
        <form method="get" className="links-filters">
          {orgParam ? <input type="hidden" name="org_id" value={orgParam} /> : null}
          {group ? <input type="hidden" name="group" value={group} /> : null}
          {goals.length > 0 ? (
            <SelectField label="Goal" name="goal" defaultValue={goal ?? undefined} options={goals.map(({ stage_key: value, label }) => ({ value, label }))} />
          ) : null}
          <SelectField label="Attribution view" name="view" defaultValue={view} options={[{ value: 'last', label: 'Last touch' }, { value: 'first', label: 'First touch' }]} />
          <SelectField label="Cost basis" name="cost" defaultValue={basis} options={[{ value: 'loaded', label: 'Loaded cost' }, { value: 'cash', label: 'Cash cost' }]} />
          <Button type="submit">Apply</Button>
        </form>
      </div>
      {groups.length > 0 ? (
        <TabLinks
          label="Channel groups"
          items={[{ href: groupHref(null), label: 'All', current: group === null }, ...groups.map((name) => ({ href: groupHref(name), label: name, current: name === group }))]}
        />
      ) : null}
    </>
  );
}
