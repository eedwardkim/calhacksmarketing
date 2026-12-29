/**
 * Locked visual grammar (V3 §7.1). Keys are the custom property names without the `--wg-` prefix;
 * tokens.css carries the same set and tokens.test.ts fails when the two differ.
 */
export const COLOR_TOKENS = {
  // Surfaces
  canvas: '#0e0e0e',
  surface: '#141414', // rail, surface, drawer
  'surface-active': '#1c1c1c', // hover and active
  'surface-sticky': '#171717', // sticky header and reconciliation strip
  cta: '#e8e8e8',
  'cta-ink': '#0e0e0e',
  'danger-subtle': '#241414',
  'steepest-drop-tint': '#2a1e13',
  'qr-island': '#ffffff', // render with forced-color-adjust: none

  // Borders. Divider and gridline are decorative and never bound an interactive control (SC 1.4.11).
  'border-divider': 'rgba(255, 255, 255, 0.08)',
  'border-gridline': 'rgba(255, 255, 255, 0.06)',
  'border-control': '#6e6e6e',
  'border-steepest-drop': '#966734',
  focus: '#8ab4f8',
  'focus-on-light': '#0e0e0e', // over the QR island and the CTA

  // Text
  'text-primary': '#f0f0f0',
  'text-secondary': '#a8a8a8',
  'text-mono': '#949494',
  'text-muted': '#8a8a8a',
  'text-placeholder': '#8a8a8a',
  'text-disabled': '#6b6b6b', // disabled controls only, below AA contrast

  // Semantic dots
  'status-measured': '#6ec89b',
  'status-estimated': '#7ab3e8',
  'status-stale': '#e5ad5b', // Stale, Immature, Bare
  'status-steepest-drop': '#e8aa63',
  'status-unavailable': '#9e9ea6', // Small sample, Unavailable
  'status-model-sensitive': '#b59be8',
  'status-error': '#eb7c7c', // Error, Retired
} as const;

export const SIZE_TOKENS = {
  'border-width': '1px',
  'focus-width': '2px',
  'focus-offset': '2px',
  'status-dot': '6px',
  'target-min': '24px', // SC 2.5.8, pointer: fine
  'reflow-min': '320px', // SC 1.4.10
  'row-comfortable': '42px', // default density
  'row-compact': '34px',
} as const;

export const FONT_TOKENS = {
  'font-ui': "'Inter', sans-serif",
  'font-mono': "'JetBrains Mono', monospace", // refs, URLs, timestamps
} as const;

export const TOKENS = { ...COLOR_TOKENS, ...SIZE_TOKENS, ...FONT_TOKENS } as const;

export type ColorToken = keyof typeof COLOR_TOKENS;
export type SizeToken = keyof typeof SIZE_TOKENS;
export type FontToken = keyof typeof FONT_TOKENS;
export type Token = keyof typeof TOKENS;

export type Density = 'comfortable' | 'compact';

/** `cssVar('focus')` is `var(--wg-focus)`. */
export function cssVar<T extends Token>(token: T): `var(--wg-${T})` {
  return `var(--wg-${token})`;
}
