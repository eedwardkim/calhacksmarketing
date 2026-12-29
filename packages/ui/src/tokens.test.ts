/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { COLOR_TOKENS, type ColorToken, cssVar, TOKENS } from './tokens';

const css = readFileSync(new URL('./tokens.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const declarations = [...css.matchAll(/--wg-([a-z0-9-]+)\s*:\s*([^;]+);/g)].map(
  ([, name, value]) => [name ?? '', (value ?? '').trim()] as const,
);

describe('design tokens', () => {
  it('declares every custom property once, inside a single :root rule', () => {
    expect(css.trim()).toMatch(/^:root\s*\{[^{}]*\}$/);
    expect(new Set(declarations.map(([name]) => name)).size).toBe(declarations.length);
  });

  it('keeps tokens.css and tokens.ts identical', () => {
    expect(Object.fromEntries(declarations)).toEqual(TOKENS);
  });

  it('references tokens through the --wg- prefix', () => {
    expect(cssVar('border-control')).toBe('var(--wg-border-control)');
  });
});

function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const channel = parseInt(hex.slice(at, at + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: ColorToken, b: ColorToken): number {
  const [light = 0, dark = 0] = [luminance(COLOR_TOKENS[a]), luminance(COLOR_TOKENS[b])].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}
const DARK_GROUNDS = ['canvas', 'surface', 'surface-active', 'surface-sticky', 'danger-subtle', 'steepest-drop-tint'] as const;

describe('WCAG 2.2 AA contrast', () => {
  // The ratios V3 §7.1 states.
  it.each([
    ['border-control', 'steepest-drop-tint', 3.18], ['border-control', 'surface-active', 3.34], ['border-control', 'canvas', 3.79],
    ['border-steepest-drop', 'steepest-drop-tint', 3.31], ['border-steepest-drop', 'surface-active', 3.48], ['border-steepest-drop', 'canvas', 3.94],
    ['cta-ink', 'cta', 15.76], ['focus-on-light', 'qr-island', 19.3],
  ] as const)('%s on %s is %f:1', (a, b, ratio) => {
    expect(Math.abs(contrast(a, b) - ratio)).toBeLessThan(0.02);
  });

  it.each(DARK_GROUNDS)('keeps text at 4.5:1 and borders, focus and dots at 3:1 on %s', (ground) => {
    for (const text of ['text-primary', 'text-secondary', 'text-mono', 'text-muted', 'text-placeholder'] as const) expect(contrast(text, ground), text).toBeGreaterThanOrEqual(4.5);
    const nonText = (Object.keys(COLOR_TOKENS) as ColorToken[]).filter((token) => token.startsWith('status-') || token === 'border-control' || token === 'border-steepest-drop' || token === 'focus');
    for (const token of nonText) expect(contrast(token, ground), token).toBeGreaterThanOrEqual(3);
  });
});
