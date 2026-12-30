import type { ClickOriginMode } from '@waggle/contracts/enums';
import { formatCount } from '@waggle/ui';

export interface ClickCounts {
  edge_clicks: number;
  origin_arrivals: number;
  click_origin_mode: ClickOriginMode;
}

/** Edge clicks and origin arrivals count different things, so they stand side by side and are never added. */
export function clickSummary({ edge_clicks: edge, origin_arrivals: origin, click_origin_mode: mode }: ClickCounts): string {
  switch (mode) {
    case 'edge': return `${formatCount(edge)} edge clicks`;
    case 'origin': return `${formatCount(origin)} origin arrivals`;
    case 'mixed': return `${formatCount(edge)} edge · ${formatCount(origin)} origin`;
    case 'none': return 'No click tracking';
  }
}
