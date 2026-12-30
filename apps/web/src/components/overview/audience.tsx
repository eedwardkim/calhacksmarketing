import type { SuppressedRow, SuppressedTable } from '@waggle/contracts/domain';
import { Facts, formatCount, Section, Table, Unavailable } from '@waggle/ui';
import { WITHHELD, WITHHELD_NOTE } from './withheld';

export interface ContactSummary {
  /** Without it no click can be tied to a contact, which is not the same as nobody clicking. */
  trackingEnabled: boolean;
  /** One row per warmth tier, named by its slug, and the total. */
  tiers: SuppressedTable;
}

export function Contacts({ contacts: { trackingEnabled, tiers } }: { contacts: ContactSummary }) {
  return (
    <Section title="Contacts">
      <p className="wg-secondary insights-note">
        Opted-in contacts of the whole organization, not only of this program. They are never matched to conversions.
      </p>
      <Table
        label="Contacts by warmth"
        columns={[{ key: 'tier', label: 'Warmth' }, { key: 'contacts', label: 'Contacts', numeric: true }]}
        footer={tiers.total ? <TierRow row={tiers.total} /> : null}
      >
        {tiers.rows.map((row) => <TierRow key={row.row_key} row={row} />)}
      </Table>
      <div className="wg-secondary insights-note">
        {trackingEnabled ? null : <p>Clicks are not tied to contacts in the privacy mode of this program, so warmth cannot be observed.</p>}
        <p>{WITHHELD_NOTE}</p>
      </div>
    </Section>
  );
}

function TierRow({ row }: { row: SuppressedRow }) {
  return (
    <tr>
      <th scope="row">{row.label}</th>
      <td data-numeric>{row.suppressed ? <Unavailable reason={WITHHELD[row.reason]} /> : formatCount(row.sample_n)}</td>
    </tr>
  );
}

export function Partners({ count }: { count: number }) {
  return (
    <Section title="Partners">
      <Facts items={[['Partners of the organization', formatCount(count)]]} />
    </Section>
  );
}
