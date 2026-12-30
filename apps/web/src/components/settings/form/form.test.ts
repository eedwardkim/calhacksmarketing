import { describe, expect, it } from 'vitest';
import { changesOf, createChecks } from './checks';
import { centsToInput, parseCents } from './money';
import { readCount, readKey, readOptionalLabel } from './text';
import { fromUtcInput, toUtcInput } from './utc';

describe('parseCents', () => {
  it.each([
    ['0', 0], ['0.00', 0], ['12', 1200], ['12.5', 1250], [' 12.05 ', 1205],
    // Each of these is off by one cent when it is multiplied as a float.
    ['1.15', 115], ['4.35', 435], ['1.005', undefined], ['19.99', 1999], ['9999999999.99', 999_999_999_999],
  ])('reads %j as %s', (text, cents) => {
    expect(parseCents(text)).toBe(cents);
  });

  it('keeps an empty field apart from a zero', () => {
    expect(parseCents('')).toBeNull();
    expect(parseCents('   ')).toBeNull();
  });

  it.each(['1,250.50', '1 250', '-5', '+5', '.5', '5.', '1e3', '$5', 'abc', '1234567890123'])('refuses %j instead of guessing', (text) => {
    expect(parseCents(text)).toBeUndefined();
  });

  it('shows what it has read', () => {
    for (const cents of [0, 5, 99, 100, 125_050]) expect(parseCents(centsToInput(cents))).toBe(cents);
    expect([null, 5, 125_050].map(centsToInput)).toEqual(['', '0.05', '1250.50']);
  });
});

describe('UTC fields', () => {
  const stored = '2026-12-31T23:59:30.000Z';

  it('leaves a stored value alone, with the seconds that the field cannot show', () => {
    expect(toUtcInput(stored)).toBe('2026-12-31T23:59');
    expect(fromUtcInput(toUtcInput(stored), stored)).toBe(stored);
    expect(fromUtcInput('', null)).toBeNull();
  });

  it('reads a change as UTC, an emptied field as none, and nothing else', () => {
    expect(fromUtcInput('2027-01-01T08:30', stored)).toBe('2027-01-01T08:30:00Z');
    expect(fromUtcInput('', stored)).toBeNull();
    for (const text of ['2027-01-01', '2027-13-01T00:00', 'soon']) expect(fromUtcInput(text)).toBeUndefined();
  });

  it('converts a stored offset to UTC', () => {
    expect(toUtcInput('2026-10-01T02:00:00+02:00')).toBe('2026-10-01T00:00');
  });
});

describe('checks', () => {
  it('reports every problem at once and never a body with one', () => {
    const { need, result } = createChecks();
    const body = { a: need('a', undefined, 'A is missing.'), b: need('b', 1, 'B is missing.'), c: need('c', undefined, 'C is missing.') };
    expect(result(body)).toMatchObject({ ok: false, errors: { a: 'A is missing.', c: 'C is missing.' } });
  });

  it('accepts null, which is an empty optional field', () => {
    const { need, result } = createChecks();
    expect(result({ a: need('a', null, 'x') })).toEqual({ ok: true, body: { a: null } });
  });

  it('keeps only the fields that differ, and says so when none does', () => {
    const before = { name: 'A', list: [{ x: 1 }], flag: true };
    expect(changesOf(before, { ok: true, body: { name: 'B', list: [{ x: 1 }], flag: true } })).toEqual({ ok: true, body: { name: 'B' } });
    expect(changesOf(before, { ok: true, body: before })).toEqual({ ok: false, errors: {}, message: 'Nothing has changed yet.' });
  });
});

describe('text fields', () => {
  it('follows the rules of the API', () => {
    expect([readKey('signed_up'), readKey(' a-1 '), readKey('Signed'), readKey('')]).toEqual(['signed_up', 'a-1', undefined, undefined]);
    expect([readOptionalLabel(' '), readOptionalLabel(' Week 1 '), readOptionalLabel('x'.repeat(201))]).toEqual([null, 'Week 1', undefined]);
    expect([readCount(''), readCount('0'), readCount('90'), readCount('1.5'), readCount('-1')]).toEqual([null, 0, 90, undefined, undefined]);
  });
});
