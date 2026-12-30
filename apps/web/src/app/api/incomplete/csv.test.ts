import { describe, expect, it } from 'vitest';
import { csvCell, csvFilename, csvRow, csvWatermark, toCsv, watermarkValue } from './csv';

const WATERMARK = {
  exportedBy: 'user-1', exportedAt: new Date('2026-10-01T12:00:00Z'), programSlug: 'spring', filter: 'all', rowCount: 1, reason: 'Weekly outreach call',
};

describe('csvCell', () => {
  it.each(['=1+1', '+1', '-1', '@SUM(A1)', '\tx', '\rx', '\nx', ' =1+1', '  \t@x', '\u00a0-1', '\n=1', ' \r\n +1'])(
    'neutralizes %j before quoting it',
    (value) => expect(csvCell(value)).toBe(`"'${value}"`),
  );

  it('quotes every cell and doubles quotes, after the prefix', () => {
    expect(csvCell('a "b", c')).toBe('"a ""b"", c"');
    expect(csvCell('="x"')).toBe(`"'=""x"""`);
    expect(csvCell('line\nbreak')).toBe('"line\nbreak"');
  });

  it('leaves harmless text alone and writes missing values as empty', () => {
    expect(csvRow(['a-b', 'x@example.invalid', ' plain', 0, null, undefined])).toBe('"a-b","x@example.invalid"," plain","0","",""');
  });
});

describe('the watermark', () => {
  it('has the exact format of the contract', () => {
    expect(csvWatermark(WATERMARK)).toBe(
      '# exported_by=user-1 exported_at=2026-10-01T12:00:00.000Z program=spring filter=all row_count=1 reason=Weekly outreach call',
    );
  });

  it('strips line breaks and leading hashes, then truncates', () => {
    expect(watermarkValue('##a\r\nb#c')).toBe('ab#c');
    expect(watermarkValue('\n#x')).toBe('x');
    expect(watermarkValue('y'.repeat(200))).toHaveLength(128);
    expect(csvWatermark({ ...WATERMARK, reason: 'z'.repeat(200) })).toMatch(/ reason=z{160}$/);
    expect(watermarkValue('🐝'.repeat(3), 2)).toBe('🐝🐝');
  });

  it('stays a single cell when the reason contains separators', () => {
    const [line] = toCsv({ ...WATERMARK, reason: 'calls,=1+1;"x"' }, ['a'], []).split('\r\n');
    expect(line).toMatch(/^"# exported_by=/);
    expect(line).toMatch(/reason=calls,=1\+1;""x"""$/);
  });
});

it('joins watermark, header and rows with CRLF', () => {
  expect(toCsv(WATERMARK, ['a', 'b'], [[1, '=2']]).split('\r\n').slice(1)).toEqual(['"a","b"', `"1","'=2"`, '']);
});

it.each([['incomplete-spring', 'incomplete-spring.csv'], ['a"; x=\r\n../b', 'a-x-..-b.csv'], ['...', 'export.csv'], ['', 'export.csv']])(
  'names the file %j as %s',
  (name, expected) => expect(csvFilename(name)).toBe(expected),
);
