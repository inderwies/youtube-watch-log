// CSV is the portable, human-readable copy of the log — the file you hand your coach
// and the file the app can read back to restore history. RFC 4180 quoting throughout.

import { normalizeEntry } from './store.js';

export const COLUMNS = [
  'id', 'date', 'time', 'name', 'serving',
  'calories', 'protein_g', 'carbs_g', 'fat_g',
  'source', 'confidence', 'notes', 'created_at', 'updated_at',
];

const BOM = '﻿'; // makes Excel open it as UTF-8

function quote(value) {
  const s = String(value ?? '');
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function serialize(entries) {
  const rows = [...entries].sort(
    (a, b) => (a.date + a.time + a.created_at).localeCompare(b.date + b.time + b.created_at)
  );
  const lines = [COLUMNS.join(',')];
  for (const e of rows) lines.push(COLUMNS.map(c => quote(e[c])).join(','));
  return BOM + lines.join('\r\n') + '\r\n';
}

/** Split CSV text into rows of raw string cells. Handles quotes, embedded commas/newlines. */
function parseRows(text) {
  const src = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
  const rows = [];
  let row = [], cell = '', inQuotes = false;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; }
        else inQuotes = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"') { inQuotes = true; continue; }
    if (ch === ',') { row.push(cell); cell = ''; continue; }
    if (ch === '\r') { if (src[i + 1] === '\n') i++; rows.push(row.concat(cell)); row = []; cell = ''; continue; }
    if (ch === '\n') { rows.push(row.concat(cell)); row = []; cell = ''; continue; }
    cell += ch;
  }
  if (cell !== '' || row.length) rows.push(row.concat(cell));
  return rows.filter(r => r.some(c => c.trim() !== ''));
}

/**
 * Parse CSV text into normalized entries.
 * Columns are matched by header name, so column order and extra columns don't matter.
 * Throws if the file has no recognisable header.
 */
export function parse(text) {
  const rows = parseRows(text);
  if (!rows.length) return [];

  const header = rows[0].map(h => h.trim().toLowerCase());
  const idx = {};
  COLUMNS.forEach(c => { idx[c] = header.indexOf(c); });

  if (idx.calories === -1 && idx.protein_g === -1) {
    throw new Error('That file has no "calories" or "protein_g" column — is it a Food Log CSV?');
  }

  const at = (row, col) => (idx[col] === -1 ? '' : (row[idx[col]] ?? '').trim());
  return rows.slice(1).map(row => normalizeEntry({
    id: at(row, 'id'),
    date: at(row, 'date'),
    time: at(row, 'time'),
    name: at(row, 'name'),
    serving: at(row, 'serving'),
    calories: at(row, 'calories'),
    protein_g: at(row, 'protein_g'),
    carbs_g: at(row, 'carbs_g'),
    fat_g: at(row, 'fat_g'),
    source: at(row, 'source'),
    confidence: at(row, 'confidence'),
    notes: at(row, 'notes'),
    created_at: at(row, 'created_at'),
  }));
}

/**
 * Merge imported rows into what's already stored. Idempotent: re-importing the same
 * file changes nothing. Same id -> the more recently updated copy wins.
 */
export function merge(existing, incoming) {
  const byId = new Map(existing.map(e => [e.id, e]));
  const changed = [];
  let added = 0, updated = 0, unchanged = 0;

  for (const row of incoming) {
    const current = byId.get(row.id);
    if (!current) { changed.push(row); added++; continue; }

    const same = COLUMNS.every(c => c === 'updated_at' || String(current[c] ?? '') === String(row[c] ?? ''));
    if (same) { unchanged++; continue; }

    if ((row.created_at || '') >= (current.created_at || '')) {
      changed.push({ ...row, photo_id: row.photo_id || current.photo_id });
      updated++;
    } else unchanged++;
  }
  return { changed, added, updated, unchanged };
}

export function filename(now = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `food-log-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}.csv`;
}
