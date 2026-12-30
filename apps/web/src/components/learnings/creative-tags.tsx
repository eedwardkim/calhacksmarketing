import type { ClickOriginMode, TagDimension } from '@waggle/contracts/enums';
import { Banner, Empty, formatCount, Section, Status, Table, Unavailable } from '@waggle/ui';
import { clickSummary } from '../shared/click-label';
import { WITHHELD } from '../overview/withheld';
import type { Cell } from './cell';

export interface TagResult {
  /** Null for the child links without a tag of this dimension. */
  tagId: string | null;
  label: string;
  deprecated: boolean;
  links: number;
  clicks: { edge_clicks: number; origin_arrivals: number; click_origin_mode: ClickOriginMode };
  /** Null when `missing` says why no tag has any. */
  conversions: Cell | null;
}

export interface CreativeTagsData {
  goalLabel: string | null;
  missing: 'locked' | 'no_goal' | 'no_run' | null;
  dimensions: { dimension: TagDimension; tags: TagResult[] }[];
}

const TITLES: Record<TagDimension, string> = { angle: 'Angle', format: 'Format' };
const MISSING = {
  locked: { reason: 'Locked in mode M0', note: null },
  no_goal: { reason: 'No primary goal to count', note: 'There is no primary goal to count here, so no goal conversions are shown.' },
  no_run: { reason: 'No attribution run yet', note: 'No attribution run yet. Goal conversions appear here after the first one.' },
};

export function CreativeTags({ data: { goalLabel, missing, dimensions } }: { data: CreativeTagsData }) {
  const note = missing && MISSING[missing].note;
  return (
    <Section title="Creative Tags">
      <Banner>
        <p>Only child links are counted here. The default link of a source bucket carries no tag, so its clicks and conversions are left out.</p>
      </Banner>
      {missing === 'locked' ? (
        <Banner tone="stale"><p>Comparing creatives by person-level outcome is locked in mode M0. Clicks are still shown.</p></Banner>
      ) : null}
      {note ? <p className="wg-secondary insights-note">{note}</p> : null}
      {dimensions.map(({ dimension, tags }) => (
        <div key={dimension} className="insights-group">
          <h3>{TITLES[dimension]}</h3>
          {tags.length === 0 ? (
            <Empty>This program has no {dimension} tags yet. Add them in Settings.</Empty>
          ) : (
            <TagTable title={TITLES[dimension]} tags={tags} goalLabel={goalLabel} reason={missing && MISSING[missing].reason} />
          )}
        </div>
      ))}
      <p className="wg-secondary insights-note">
        Tags are listed by name. The links of two tags can differ in audience, place and time, so these numbers do not show that one tag works better.
        {missing === null ? ' Goal conversions follow the last touch of the current attribution run.' : null}
      </p>
    </Section>
  );
}

function TagTable({ title, tags, goalLabel, reason }: { title: string; tags: readonly TagResult[]; goalLabel: string | null; reason: string | null }) {
  return (
    <Table
      label={`${title} tags`}
      columns={[
        { key: 'tag', label: 'Tag' },
        { key: 'links', label: 'Child links', numeric: true },
        { key: 'clicks', label: 'Clicks', numeric: true },
        { key: 'conversions', label: goalLabel === null ? 'Goal conversions' : `${goalLabel} (last touch)`, numeric: true },
      ]}
    >
      {tags.map((tag) => (
        <tr key={tag.tagId ?? 'untagged'}>
          <th scope="row">{tag.label}{tag.deprecated ? <span className="wg-muted"> (deprecated)</span> : null}</th>
          <td data-numeric>{formatCount(tag.links)}</td>
          <td data-numeric><Clicks tag={tag} /></td>
          <td data-numeric><Conversions tag={tag} reason={reason} /></td>
        </tr>
      ))}
    </Table>
  );
}

const NO_LINKS = 'No child link carries this tag';

/** No clicks on one tag say nothing about whether the program tracks them, unlike on the Overview. */
function Clicks({ tag: { links, clicks } }: { tag: TagResult }) {
  if (links === 0) return <Unavailable reason={NO_LINKS} />;
  return clicks.click_origin_mode === 'none' ? 'No clicks yet' : clickSummary(clicks);
}

function Conversions({ tag: { links, conversions }, reason }: { tag: TagResult; reason: string | null }) {
  if (links === 0) return <Unavailable reason={NO_LINKS} />;
  if (conversions === null) return <Unavailable reason={reason ?? 'Not available'} />;
  return conversions.count === null ? <Status tone="unavailable">{WITHHELD[conversions.withheld]}</Status> : formatCount(conversions.count);
}
