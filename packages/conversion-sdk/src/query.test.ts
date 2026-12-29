import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { queryParameters, replaceParameters, safeNext } from './query';

const url = (path: string) => new URL(path, 'https://origin.example');

describe('queryParameters', () => {
  it('keeps the raw text next to the decoded name', () => {
    expect(queryParameters('?a=%2f&n%65xt=x=y&b&&%zz=1')).toEqual([
      { raw: 'a=%2f', name: 'a', rawValue: '%2f' },
      { raw: 'n%65xt=x=y', name: 'next', rawValue: 'x=y' },
      { raw: 'b', name: 'b', rawValue: '' },
      { raw: '%zz=1', name: '%zz', rawValue: '1' },
    ]);
    expect(queryParameters('')).toEqual([]);
  });

  it('recognizes a name exactly when URLSearchParams does', () => {
    const piece = fc.constantFrom('r', 'e', 'f', '%72', '%65', '%66', '%', '+', '=', '&', '%E0', 'ref', 'ref=');
    fc.assert(fc.property(fc.array(piece, { maxLength: 8 }), (pieces) => {
      const search = pieces.join('');
      expect(queryParameters(search).some(({ name }) => name === 'ref')).toBe(new URLSearchParams(search).has('ref'));
    }), { numRuns: 1000 });
  });
});

describe('replaceParameters', () => {
  it('removes and appends without touching the rest', () => {
    const page = url('/a%20b?x=%2f+%41&r%65f=1&y&ref=2#top');
    expect(replaceParameters(page, ['ref'])).toBe('https://origin.example/a%20b?x=%2f+%41&y#top');
    expect(replaceParameters(page, ['ref'], ['ref=3'])).toBe('https://origin.example/a%20b?x=%2f+%41&y&ref=3#top');
    expect(replaceParameters(url('/?ref=1'), ['ref'])).toBe('https://origin.example/');
  });

  it('never leaves a path that reads as another host', () => {
    expect(replaceParameters(new URL('https://origin.example//evil.example/x?ref=1'), ['ref'])).toBe('https://origin.example/evil.example/x');
  });
});

describe('safeNext', () => {
  it.each([
    ['?next=%2Fapply%3Ftab%3D%2525', '/apply?tab=%25'], ['?next=%2Fa&next=%2Fa', null], ['?next=%2F%2Fevil.example', null], ['?next=', null], ['?tab=1', null],
  ])('%s gives %j', (search, expected) => {
    expect(safeNext(search)).toBe(expected);
  });
});
