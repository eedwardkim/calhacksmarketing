/** `perProgram` tabs show one program at a time and therefore a program picker. */
export const SETTINGS_TABS = [
  { key: 'organization', label: 'Organization & Programs', perProgram: false },
  { key: 'stages', label: 'Stages', perProgram: true },
  { key: 'tags', label: 'Tags', perProgram: true },
  { key: 'costs', label: 'Cost Presets', perProgram: true },
  { key: 'connectors', label: 'Connectors & Capabilities', perProgram: false },
  { key: 'roles', label: 'Roles & Access', perProgram: false },
  { key: 'privacy', label: 'Privacy, Retention & Audit', perProgram: true },
  { key: 'display', label: 'Display & Presets', perProgram: false },
] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];
export type SettingsTabKey = SettingsTab['key'];

/** An unknown name opens the first tab, like no name at all. */
export const settingsTab = (key: string | undefined): SettingsTab => SETTINGS_TABS.find((tab) => tab.key === key) ?? SETTINGS_TABS[0];
