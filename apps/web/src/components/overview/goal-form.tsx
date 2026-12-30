import { Button, SelectField, type SelectOption } from '@waggle/ui';

interface GoalFormProps {
  orgParam: string | null;
  goals: readonly SelectOption[];
  current: string | null;
}

/** A plain GET form, so the choice is in the address and works without scripts. */
export function GoalForm({ orgParam, goals, current }: GoalFormProps) {
  if (goals.length === 0) return null;
  const options = current === null ? [{ value: '', label: 'Choose a goal' }, ...goals] : goals;
  return (
    <form method="get" className="wg-form insights-goal">
      {orgParam === null ? null : <input type="hidden" name="org_id" value={orgParam} />}
      <SelectField label="Goal" name="goal" defaultValue={current ?? ''} options={options} />
      <Button type="submit">Apply</Button>
    </form>
  );
}
