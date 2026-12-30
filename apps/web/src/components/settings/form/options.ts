import type { SelectOption } from '@waggle/ui';

export const optionsOf = <Value extends string>(labels: Readonly<Record<Value, string>>): SelectOption[] =>
  Object.entries<string>(labels).map(([value, label]) => ({ value, label }));
