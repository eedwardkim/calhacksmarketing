import type { VaultAad, WrappedSecretEnvelope } from '@waggle/contracts/domain';
import type { Database, TenantTx } from '@waggle/db';
import type { Selectable } from 'kysely';

export type StoredSecret = Selectable<Database['connection_secret']>;

export function secretAad(row: StoredSecret): VaultAad {
  return {
    orgId: row.org_id, connectionId: row.connection_id, secretName: row.secret_name, provider: row.provider,
    keyVersion: row.key_version, wrapKeyVersion: row.wrap_key_version,
  };
}

export function secretEnvelope(row: StoredSecret): WrappedSecretEnvelope {
  const { key_version, wrap_key_version, ephemeral_pub_key, wrap_nonce, wrapped_dek, ciphertext_nonce, ciphertext, aad_canonical } = row;
  return { key_version, wrap_key_version, ephemeral_pub_key, wrap_nonce, wrapped_dek, ciphertext_nonce, ciphertext, aad_canonical };
}

export function loadSecrets(trx: TenantTx, orgId: string, connectionId: string): Promise<StoredSecret[]> {
  return trx.selectFrom('connection_secret').selectAll().where('org_id', '=', orgId).where('connection_id', '=', connectionId).orderBy('secret_name').execute();
}
