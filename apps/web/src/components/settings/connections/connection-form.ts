import type { ConnectionSettings } from '@waggle/contracts/dtos';
import type { ConnectionStatus, ConnectionTestStatus } from '@waggle/contracts/enums';
import { changesOf, createChecks, type FormResult } from '../form/checks';

export const CONNECTION_STATUS_LABELS: Readonly<Record<ConnectionStatus, string>> = {
  pending: 'Not active yet',
  active: 'Active',
  error: 'Error',
  disabled: 'Disabled',
};
export const TEST_STATUS_LABELS: Readonly<Record<ConnectionTestStatus, string>> = { pending: 'Waiting for a result', ok: 'Passed', failed: 'Failed' };

export interface ConnectionFields {
  display_name: string;
  /** Empty: the whole organization. */
  program_id: string;
  config: string;
}
export interface NewConnectionFields extends ConnectionFields {
  connector_type: string;
}
export interface EditConnectionFields extends ConnectionFields {
  /** Empty keeps the status, because only a person's own choice may be sent. */
  status: '' | 'active' | 'disabled';
}

const NAME_MAX = 120;
const NAME_ERROR = `Enter 1 to ${NAME_MAX} characters.`;
const CONFIG_KEY = /^[a-z][a-z0-9_]{0,63}$/;
const CONFIG_ERROR = 'Enter a JSON object whose names use lowercase letters, digits and underscores.';

const readName = (text: string): string | undefined => {
  const name = text.trim();
  return name.length > 0 && name.length <= NAME_MAX ? name : undefined;
};

/** Null is an empty field, undefined is not a usable object. */
export function readConfig(text: string): Record<string, unknown> | null | undefined {
  if (text.trim() === '') return null;
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
    return Object.keys(value).every((key) => CONFIG_KEY.test(key)) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

export function connectionCreateBody(values: NewConnectionFields) {
  const { need, result } = createChecks();
  const config = need('config', readConfig(values.config), CONFIG_ERROR);
  return result({
    connector_type: need('connector_type', values.connector_type || undefined, 'Choose a connector type.'),
    display_name: need('display_name', readName(values.display_name), NAME_ERROR),
    program_id: values.program_id || null,
    ...(config !== null && { config }),
  });
}

type ConnectionPatch = Partial<Pick<ConnectionSettings, 'display_name' | 'program_id' | 'status'> & { config: Record<string, unknown> }>;

/** The API never returns the stored configuration, so whatever is entered counts as a change. */
export function connectionPatchBody(connection: ConnectionSettings, values: EditConnectionFields): FormResult<ConnectionPatch> {
  const { need, result } = createChecks();
  const config = need('config', readConfig(values.config), CONFIG_ERROR);
  const patch: ConnectionPatch = {
    display_name: need('display_name', readName(values.display_name), NAME_ERROR),
    program_id: values.program_id || null,
    ...(values.status !== '' && { status: values.status }),
    ...(config !== null && { config }),
  };
  return changesOf<ConnectionPatch>(connection, result(patch));
}

export interface SecretFields {
  secret_name: string;
  value: string;
}

const SECRET_NAME = /^[a-z][a-z0-9_.-]{0,63}$/;
const SECRET_NAME_ERROR = 'Start with a lowercase letter. Digits, dots, dashes and underscores may follow.';
const SECRET_MAX = 16_384;

export function secretBody(values: SecretFields) {
  const { need, result } = createChecks();
  const name = values.secret_name.trim();
  const usable = values.value.length > 0 && values.value.length <= SECRET_MAX;
  return result({
    secret_name: need('secret_name', SECRET_NAME.test(name) ? name : undefined, SECRET_NAME_ERROR),
    // Not trimmed: spaces and line breaks can be part of a credential.
    value: need('value', usable ? values.value : undefined, `Enter the credential, up to ${SECRET_MAX} characters.`),
  });
}
