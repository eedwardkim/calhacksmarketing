// The one CSV serializer of the app (V3 §4.3), pure so that every export route can use it. The order of the
// two steps is part of the contract: neutralize formulas first, then quote.

export const CSV_CONTENT_TYPE = 'text/csv; charset=utf-8';

const STARTS_FORMULA = /^(?:[=+\-@\t\r\n]|\s+[=+\-@])/;

/** CWE-1236, then RFC 4180. Spreadsheets skip leading whitespace, so a formula may hide behind it. */
export function csvCell(value: string | number | null | undefined): string {
  const text = value === null || value === undefined ? '' : String(value);
  return quote(STARTS_FORMULA.test(text) ? `'${text}` : text);
}

const quote = (text: string): string => `"${text.replaceAll('"', '""')}"`;

export function csvRow(cells: readonly (string | number | null | undefined)[]): string {
  return cells.map(csvCell).join(',');
}

export interface CsvWatermark {
  exportedBy: string;
  exportedAt: Date;
  programSlug: string;
  filter: string;
  rowCount: number;
  reason: string;
}

const VALUE_MAX = 128;
const REASON_MAX = 160;

/** Strips line breaks and leading "#", then cuts to length. Counts code points, so no character is cut in half. */
export function watermarkValue(value: string, max = VALUE_MAX): string {
  return [...value.replace(/[\r\n]/g, '').replace(/^#+/, '')].slice(0, max).join('');
}

export function csvWatermark({ exportedBy, exportedAt, programSlug, filter, rowCount, reason }: CsvWatermark): string {
  const line =
    `# exported_by=${watermarkValue(exportedBy)} exported_at=${exportedAt.toISOString()} program=${watermarkValue(programSlug)}` +
    ` filter=${watermarkValue(filter)} row_count=${rowCount} reason=${watermarkValue(reason, REASON_MAX)}`;
  // A separator in the reason would otherwise start a new cell, and that cell could be a formula.
  return /[",;\t]/.test(line) ? quote(line) : line;
}

export function toCsv(watermark: CsvWatermark, header: readonly string[], rows: readonly (readonly (string | number | null | undefined)[])[]): string {
  return [csvWatermark(watermark), csvRow(header), ...rows.map(csvRow), ''].join('\r\n');
}

/** Letters, digits, dots, dashes and underscores only, so the header needs no escaping. */
export function csvFilename(name: string): string {
  const safe = name
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 100);
  return `${safe || 'export'}.csv`;
}
