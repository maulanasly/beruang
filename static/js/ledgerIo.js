// Per-asset CSV/JSON import-export (legacy Vue ledger-I/O parity).
// Pure functions, no framework.
import { isOldRow } from './deposits.js';
import { upgradeStocks } from './holdings.js';

export const ASSET_COLUMNS = {
    'mutual-funds': ['name', 'date', 'installment_amount', 'withdrawal', 'current_value'],
    stocks: ['symbol', 'date', 'installment_amount', 'withdrawal', 'dividends', 'dividend_yield', 'shares', 'current_value'],
    'term-deposits': ['date', 'amount', 'interest_rate', 'term_months', 'maturity_date', 'rollover'],
};
// Files exported by earlier versions; old rows are converted by deposits.js
// and holdings.js.
const OLD_COLUMNS = {
    'mutual-funds': ['date', 'installment_amount', 'current_value'],
    stocks: ['symbol', 'date', 'installment_amount', 'new_share_purchases', 'dividends', 'dividend_yield', 'current_value'],
    'term-deposits': ['date', 'installment_amount', 'current_value', 'term_months', 'maturity_date'],
};
const isOld = (asset, row) => asset === 'term-deposits' ? isOldRow(row)
    : asset === 'stocks' ? row.new_share_purchases !== undefined : false;
const upgrade = (asset, rows) => asset === 'stocks' ? upgradeStocks(rows) : rows;

const NUMERIC_FIELDS = new Set([
    'installment_amount', 'current_value', 'new_share_purchases', 'withdrawal', 'shares',
    'dividends', 'dividend_yield', 'term_months', 'amount', 'interest_rate', 'rollover',
]);

// Left out of a row when absent, so older rows stay as they were.
const OPTIONAL = new Set(['name', 'withdrawal', 'shares']);

const HEADER_ALIASES = { 'stock code': 'symbol', symbol: 'symbol' };

export function columnsFor(asset) { return ASSET_COLUMNS[asset] || []; }

function escapeCsvValue(value) {
    const text = String(value ?? '');
    if (/[",;\r\n]/.test(text)) return `"${text.replaceAll('"', '""')}"`;
    return text;
}

/**
 * CSV text from rows of cells, header first. `excelId` writes what Excel with
 * Indonesian regional settings expects: semicolons, decimal commas in the
 * columns `isNumber` picks, and a byte-order mark so it reads UTF-8.
 */
export function toCsv(rows, isNumber, excelId = false) {
    if (!excelId) return rows.map(r => r.map(escapeCsvValue).join(',')).join('\n');
    // A decimal comma is not the separator here, so numbers need no quotes.
    return '\uFEFF' + rows.map((r, line) => r.map((v, col) => line > 0 && isNumber(col)
        ? String(v ?? '').replace('.', ',') : escapeCsvValue(v)).join(';')).join('\r\n');
}

export function exportLedgerCsv(asset, entries, excelId = false) {
    const columns = columnsFor(asset);
    const rows = (entries || []).map(e => columns.map(c => e[c]));
    return toCsv([columns, ...rows], col => NUMERIC_FIELDS.has(columns[col]), excelId);
}

export function exportLedgerJson(asset, entries) {
    return JSON.stringify({ asset, version: 1, exportedAt: new Date().toISOString(), entries: entries || [] }, null, 2);
}

export function exportLedgerCsvTemplate(asset, excelId = false) {
    const columns = columnsFor(asset);
    const sample = columns.map(c => {
        if (c === 'date') return '2026-07-31';
        if (c === 'symbol') return 'BBCA';
        if (c === 'name') return 'Reksa Dana A';
        if (c === 'shares') return '100';
        if (c === 'withdrawal' || c === 'dividends' || c === 'dividend_yield') return '0';
        if (c === 'maturity_date') return '2027-07-31';
        if (c === 'term_months') return '12';
        if (c === 'amount') return '10000000';
        if (c === 'interest_rate') return '4';
        if (c === 'rollover') return '0';
        return '1000000';
    });
    const header = columns.map(c => (c === 'symbol' ? 'stock code' : c));
    return `${toCsv([header, sample], () => false, excelId)}\n`;
}

function isValidDate(v) { return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v); }

/**
 * Spreadsheet dates to ISO: "2026-07-31" stays, "31/07/2026" and
 * "31-07-2026" (day first, as id-ID Excel writes them) and "2026/07/31"
 * convert. Anything else is returned as-is and fails validation.
 */
export function normalizeDate(raw) {
    const s = String(raw ?? '').trim();
    const pad = (n) => String(n).padStart(2, '0');
    let m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(s);
    if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
    m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
    if (m) return `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
    return s;
}

/**
 * Spreadsheet numbers to Number. Strips "Rp", "IDR", "%" and spaces.
 * `decimalComma` (semicolon-separated files, i.e. id-ID Excel) reads
 * "1.500.000,5" as 1500000.5; otherwise "1,500,000.5" is read, and a value
 * like "1.500.000" with several dots is still taken as thousands.
 */
export function parseNumber(raw, decimalComma = false) {
    let s = String(raw ?? '').replace(/\s| |rp|idr|%/gi, '');
    if (s === '') return 0;
    if (decimalComma) s = s.replace(/\./g, '').replace(',', '.');
    else if (/^-?\d{1,3}(\.\d{3}){2,}$/.test(s)) s = s.replace(/\./g, '');
    // One comma not followed by exactly three digits ("2,5", "12,75") can
    // only be a decimal comma; "1,500" keeps the thousands reading.
    else if (/^-?\d+,(\d{1,2}|\d{4,})$/.test(s)) s = s.replace(',', '.');
    else s = s.replace(/,/g, '');
    return s === '-' ? NaN : Number(s);
}

/** Separator of a CSV header line: the most common of ; tab or comma. */
function detectDelimiter(line) {
    const count = (ch) => line.split(ch).length - 1;
    const best = [';', '\t', ','].map(ch => [ch, count(ch)]).sort((a, b) => b[1] - a[1])[0];
    return best[1] > 0 ? best[0] : ',';
}

function parseCsvRow(line, delimiter = ',') {
    const values = [];
    let current = '', inQuotes = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (inQuotes) {
            if (ch === '"') {
                if (line[i + 1] === '"') { current += '"'; i++; }
                else inQuotes = false;
            } else current += ch;
        } else if (ch === '"') inQuotes = true;
        else if (ch === delimiter) { values.push(current); current = ''; }
        else current += ch;
    }
    values.push(current);
    return values;
}

export function parseLedgerCsv(asset, text) {
    let columns = columnsFor(asset);
    const errors = [], entries = [];
    const rawLines = String(text || '').split(/\r?\n/);
    const headerLine = rawLines.findIndex(l => l.trim() !== '');
    if (headerLine === -1) return { entries: [], errors: [{ line: 1, type: 'empty' }] };
    // Excel "CSV UTF-8" starts with a byte-order mark; id-ID Excel separates
    // with ";" and writes decimal commas.
    const headerText = rawLines[headerLine].replace(/^﻿/, '');
    const delimiter = detectDelimiter(headerText);
    const decimalComma = delimiter === ';';
    const header = parseCsvRow(headerText, delimiter).map(h => h.trim().toLowerCase());
    const resolved = header.map(h => HEADER_ALIASES[h] ?? h);
    if (resolved.join(',') === OLD_COLUMNS[asset]?.join(',')) columns = OLD_COLUMNS[asset];
    if (resolved.join(',') !== columns.join(',')) {
        return { entries: [], errors: [{ line: headerLine + 1, type: 'missingHeader' }] };
    }
    rawLines.slice(headerLine + 1).forEach((line, index) => {
        if (!line.trim()) return;
        const lineNumber = headerLine + index + 2;
        const values = parseCsvRow(line, delimiter);
        const entry = {};
        columns.forEach((column, i) => {
            const raw = values[i]?.trim() ?? '';
            if (column === 'date' || column === 'maturity_date') entry[column] = raw === '' ? '' : normalizeDate(raw);
            else if (NUMERIC_FIELDS.has(column)) entry[column] = parseNumber(raw, decimalComma);
            else entry[column] = raw;
        });
        const rowErrors = [];
        if (!isValidDate(entry.date)) rowErrors.push({ line: lineNumber, type: 'invalidDate', field: 'date' });
        for (const column of columns) {
            if (NUMERIC_FIELDS.has(column) && (entry[column] === undefined || Number.isNaN(entry[column]))) {
                rowErrors.push({ line: lineNumber, type: 'invalidNumber', field: column });
            }
        }
        if (rowErrors.length) errors.push(...rowErrors);
        else entries.push(entry);
    });
    return { entries: upgrade(asset, entries), errors };
}

export function parseLedgerJson(asset, text) {
    let parsed;
    try { parsed = JSON.parse(text); }
    catch { return { entries: [], errors: [{ line: 1, type: 'invalidJson' }] }; }
    const rawEntries = Array.isArray(parsed) ? parsed : parsed?.entries;
    if (!Array.isArray(rawEntries)) return { entries: [], errors: [{ line: 1, type: 'missingHeader' }] };
    const errors = [], entries = [];
    rawEntries.forEach((entry, index) => {
        const line = index + 1;
        const value = entry && typeof entry === 'object' ? entry : {};
        const columns = isOld(asset, value) ? [...new Set([...OLD_COLUMNS[asset], ...(asset === 'stocks' ? ['shares'] : [])])] : columnsFor(asset);
        const rowErrors = [];
        if (!isValidDate(value.date)) rowErrors.push({ line, type: 'invalidDate', field: 'date' });
        for (const column of columns) {
            // Lenient like the CSV path: numeric strings coerce (spreadsheets
            // and hand-edited backups); only truly non-numeric values fail.
            if (NUMERIC_FIELDS.has(column) && value[column] != null && value[column] !== '' &&
                Number.isNaN(Number(value[column]))) {
                rowErrors.push({ line, type: 'invalidNumber', field: column });
            }
        }
        if (rowErrors.length) errors.push(...rowErrors);
        else {
            const cleaned = { date: value.date };
            columns.forEach(column => {
                if (column === 'date' || (OPTIONAL.has(column) && value[column] == null)) return;
                cleaned[column] = value[column] ?? (NUMERIC_FIELDS.has(column) ? 0 : '');
            });
            entries.push(cleaned);
        }
    });
    return { entries: upgrade(asset, entries), errors };
}

export function download(filename, text, mime = 'text/plain') {
    const blob = new Blob([text], { type: mime });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
}
