/*
 * CSV parsing + Samsung Health export file lookup helpers.
 *
 * The export's CSVs have two format quirks (see extract.js header comment
 * for the full story):
 *   1. Line 1 of every file is a metadata comment, not the header.
 *   2. Data rows are sometimes one field longer than the header row.
 *      pandas' `index_col=False` fix keeps the FIRST N fields (N = header
 *      length) and drops any trailing extra field(s) -- so we replicate
 *      that exact behavior here rather than shifting columns.
 */

// Parse raw CSV text into an array of records (each record = array of
// field strings). Handles quoted fields, embedded commas, embedded
// newlines, and escaped quotes ("").
function parseCsvRecords(text) {
  const records = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const len = text.length;
  let i = 0;

  const pushField = () => { row.push(field); field = ''; };
  const pushRow = () => { pushField(); records.push(row); row = []; };

  while (i < len) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQuotes = false; i++; continue;
      }
      field += c; i++; continue;
    }
    if (c === '"') { inQuotes = true; i++; continue; }
    if (c === ',') { pushField(); i++; continue; }
    if (c === '\r') { i++; continue; }
    if (c === '\n') { pushRow(); i++; continue; }
    field += c; i++;
  }
  // flush trailing field/row if the file doesn't end with a newline
  if (field.length > 0 || row.length > 0) pushRow();

  // drop fully-empty trailing records (blank lines at EOF)
  while (records.length && records[records.length - 1].length === 1 && records[records.length - 1][0] === '') {
    records.pop();
  }
  return records;
}

// Given raw CSV text for one Samsung Health export file, return an array
// of plain objects keyed by header column name.
function parseSamsungCsv(text) {
  const records = parseCsvRecords(text);
  if (records.length < 2) return { header: [], rows: [] };
  // records[0] = metadata comment line (skiprows=1), records[1] = real header
  const header = records[1];
  const rows = [];
  for (let r = 2; r < records.length; r++) {
    const fields = records[r];
    if (fields.length === 1 && fields[0] === '') continue; // stray blank line
    const obj = {};
    for (let c = 0; c < header.length; c++) {
      obj[header[c]] = c < fields.length ? fields[c] : '';
    }
    rows.push(obj);
  }
  return { header, rows };
}

// Find the export CSV file(s) in `csvMap` (basename -> text) whose
// basename matches `nameRegex`, pick the alphabetically-first match
// (mirrors `sorted(matches)[0]` in the reference python script), and
// parse it. Returns null if no match.
function loadSamsungCsv(csvMap, nameRegex) {
  const matches = Object.keys(csvMap)
    .filter(name => name.endsWith('.csv') && nameRegex.test(name))
    .sort();
  if (!matches.length) return null;
  try {
    return parseSamsungCsv(csvMap[matches[0]]);
  } catch (e) {
    console.error(`Failed to parse ${matches[0]}:`, e);
    return null;
  }
}

function toNum(v) {
  if (v === undefined || v === null || v === '') return NaN;
  const n = Number(v);
  return Number.isNaN(n) ? NaN : n;
}
