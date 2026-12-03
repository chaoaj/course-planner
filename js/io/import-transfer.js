// Reads transfer credit from MyMadison text: the Transfer Credit Report ("Source Institution", "Incoming Course",
// "Equivalent Course" blocks) or the unofficial transcript ("Transfer Credit from <college>, VA" sections). Copy the
// page, paste it (or save it as a .txt file), and the rows become Other credit rows on the Transfer credit tab.

import { catalog, canonical, getCourse } from '../catalog.js';
import { uid } from '../util.js';

// Virginia community colleges (the VCCS). The report writes "Piedmont Virginia CC"; the transcript spells it out.
const VCCS_RE = /blue ridge|brightpoint|camp\b|central virginia|danville|eastern shore|germanna|reynolds|laurel ridge|lord fairfax|mountain gateway|dabney|new river|northern virginia|\bnova\b|patrick (?:&|and) henry|piedmont virginia|rappahannock|southside virginia|southwest virginia|tidewater|virginia highlands|virginia peninsula|virginia western|wytheville/i;
const TWO_YEAR_RE = /community college|\bCC\b|county college|technical college|junior college|rowan college of south jersey/i;
const MILITARY_RE = /joint services|military|air university|coast guard|\bJST\b/i;
const SHORT_NAMES = {
  'piedmont virginia': 'Piedmont Virginia Community College (PVCC)',
  'blue ridge': 'Blue Ridge Community College (BRCC)',
  'northern virginia': 'Northern Virginia Community College (NOVA)'
};

const LABELS = ['Transfer Term', 'Incoming Course', 'Units Taken', 'Grade Input', 'Course Level', 'Status', 'Equivalent Course', 'Units', 'Grade'];
// "ARTH 205 PREHIST TO RENAISSANCE 0.00 3.00 CR 0.000"
const ROW_RE = /^([A-Z]{2,5})\s+([0-9O]{3}[A-Z]?)\s+(.*?)\s+(\d+\.\d{2})\s+(\d+\.\d{2})(?:\s+([A-Z][A-Z+-]{0,2}))?\s+(\d+\.\d{3})$/;
const SMALL_WORDS = new Set(['a', 'an', 'and', 'as', 'at', 'for', 'from', 'in', 'of', 'on', 'or', 'the', 'to', 'with']);
const ACRONYMS = new Set(['CS', 'IT', 'UNST', 'WRTC', 'GNED', 'US', 'AI', 'II', 'III', 'IV']);

function niceTitle(text) {
  return String(text ?? '').split(/\s+/).filter(Boolean).map((word, index) => {
    if (ACRONYMS.has(word.toUpperCase())) return word.toUpperCase();
    if (index && SMALL_WORDS.has(word.toLowerCase())) return word.toLowerCase();
    return word[0].toUpperCase() + word.slice(1).toLowerCase();
  }).join(' ');
}

// "MATH  OOO" → "MATH 000"; "CS 149" stays.
function jmuCode(text) {
  const match = String(text ?? '').trim().match(/^([A-Z]{2,5})\s+([0-9O]{3}[A-Z]?)$/);
  return match ? `${match[1]} ${match[2].replace(/O/g, '0')}` : '';
}

export function institutionType(college, typeText = '') {
  if (/4\s*year/i.test(typeText)) return 'four-year';
  if (/2\s*year/i.test(typeText)) return 'two-year';
  if (MILITARY_RE.test(college)) return 'other';
  if (TWO_YEAR_RE.test(college) || VCCS_RE.test(college)) return 'two-year';
  return 'four-year';
}

function collegeName(raw) {
  const name = String(raw ?? '').trim();
  const key = Object.keys(SHORT_NAMES).find((short) => name.toLowerCase().startsWith(short));
  return key ? SHORT_NAMES[key] : name.replace(/\bCC$/, 'Community College');
}

// GNED rows count for a General Education domain: from the description ("GENERAL EDUCATION C2HQC") or, when the
// report shows only the number, from it: GNED 1·area·domain (GNED 113 = C1W, GNED 121 = C2HQC).
function genEdFor(code, description) {
  if (!code.startsWith('GNED')) return { domain: '', guessed: false };
  const found = String(description ?? '').match(/\bC([1-5])([A-Z]{1,3})\b/);
  if (found) return { domain: `C${found[1]}${found[2]}`, guessed: false };
  const number = code.match(/GNED 1(\d)(\d)/);
  const area = number && catalog.gened?.areas?.[Number(number[1]) - 1];
  const domain = area?.domains?.[Number(number[2]) - 1]?.id ?? '';
  return { domain, guessed: Boolean(domain) };
}

/* ---------- Transfer Credit Report ---------- */

function parseReport(lines) {
  const posted = [];
  const rejected = [];
  let college = '';
  let type = '';
  let block = null;
  let lastIncoming = '';
  const finish = () => {
    if (!block) return;
    const incoming = block['Incoming Course'] || lastIncoming;
    if (block['Incoming Course']) lastIncoming = block['Incoming Course'];
    const entry = {
      college,
      type,
      term: block['Transfer Term'] ?? '',
      incoming,
      grade: block['Grade Input'] ?? '',
      code: jmuCode(block['Equivalent Course']),
      credits: Number(block.Units) || 0
    };
    if (/^posted$/i.test(block.Status ?? '') && entry.code) posted.push(entry);
    else if (/^rejected$/i.test(block.Status ?? '')) rejected.push(entry);
    block = null;
  };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const source = line.match(/^Source Institution\s*(.+)$/i);
    if (source) { finish(); college = collegeName(source[1]); type = ''; lastIncoming = ''; continue; }
    const kind = line.match(/^Institution Type\s*(.+)$/i);
    if (kind) { type = kind[1]; continue; }
    if (!LABELS.includes(line)) continue;
    if (line === 'Transfer Term') { finish(); block = {}; }
    if (!block) continue;
    const next = lines[index + 1];
    if (next !== undefined && !LABELS.includes(next) && !/^Source Institution/i.test(next)) {
      block[line] = next;
      index += 1;
    } else {
      block[line] = '';
    }
  }
  finish();
  return {
    format: 'report',
    rows: posted.map((entry) => ({
      code: entry.code,
      credits: entry.credits,
      college: entry.college,
      type: entry.type,
      incoming: entry.incoming,
      description: '',
      grade: entry.grade
    })),
    rejected
  };
}

/* ---------- Unofficial transcript ---------- */

function parseTranscript(lines) {
  // A long title can wrap: "SCOM 121 FUND HUMAN COMM:" / "0.00 2.00 CR 0.000" / "PRESENTATIONS".
  const joined = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!ROW_RE.test(line) && /^[A-Z]{2,5}\s+[0-9O]{3}[A-Z]?\s/.test(line) && /^\d+\.\d{2}\s+\d+\.\d{2}/.test(lines[index + 1] ?? '')) {
      const tail = /^[A-Z][A-Z &/,:-]*$/.test(lines[index + 2] ?? '') && !/^[A-Z]{2,5}\s+[0-9O]{3}/.test(lines[index + 2]) ? lines[index + 2] : '';
      joined.push(`${line} ${tail} ${lines[index + 1]}`.replace(/\s+/g, ' '));
      index += tail ? 2 : 1;
      continue;
    }
    joined.push(line);
  }
  const rows = [];
  let college = '';
  let state = '';
  let inTransfer = false;
  for (const line of joined) {
    const section = line.match(/^Transfer Credit from (.+?)(?:,\s*([A-Z]{2}))?$/);
    if (section) { college = collegeName(section[1]); state = section[2] ?? ''; inTransfer = true; continue; }
    if (line.startsWith('Course Trans GPA')) { inTransfer = false; continue; }
    if (!inTransfer) continue;
    const match = line.match(ROW_RE);
    if (!match) continue;
    const [, subject, number, description, , earned, grade] = match;
    rows.push({
      code: `${subject} ${number.replace(/O/g, '0')}`,
      credits: Number(earned) || 0,
      college,
      type: '',
      state,
      incoming: '',
      description: description.trim(),
      grade: grade && grade !== 'CR' ? grade : ''
    });
  }
  return { format: 'transcript', rows, rejected: [] };
}

/* ---------- Public ---------- */

// Text from the report or transcript (pasted, or a saved .txt or .html page) → parsed rows.
export function parseTransferText(text) {
  const plain = /<\w+[^>]*>/.test(text)
    ? new DOMParser().parseFromString(text, 'text/html').body.innerText
    : text;
  const lines = plain.split(/\r?\n/).map((line) => line.replace(/ /g, ' ').trim()).filter(Boolean);
  if (lines.some((line) => line === 'Equivalent Course') && lines.some((line) => line === 'Incoming Course')) return parseReport(lines);
  return parseTranscript(lines);
}

// Turns parsed rows into Other credit rows plus the transfer details and notes for the advisor.
export function transferRowsFromText(text) {
  const parsed = parseTransferText(text);
  const notes = [];
  const colleges = [];
  const general = new Map();
  const credit = parsed.rows.map((row) => {
    if (row.college && !colleges.includes(row.college)) colleges.push(row.college);
    const code = canonical(row.code);
    const { domain, guessed } = genEdFor(row.code, row.description);
    if (domain) notes.push(`${row.code} counts for General Education ${domain}${guessed ? ' (read from the GNED number; confirm)' : ''}.`);
    else if (row.code.endsWith(' 000')) general.set(row.code, [...(general.get(row.code) ?? []), row]);
    else if (!getCourse(code)) notes.push(`${row.code} isn't in the app's course list; it counts as transfer credit only.`);
    // The catalog title, unless it's a placeholder description ("General Education: …", "Transfer credit: …").
    const catalogTitle = getCourse(code)?.title ?? '';
    const title = row.description ? niceTitle(row.description) : /^(General Education|Transfer credit)\b/.test(catalogTitle) || code.endsWith(' 000') ? '' : catalogTitle;
    return {
      id: uid('credit'),
      code,
      credits: row.credits,
      grade: '',
      source: 'Other college',
      institution: institutionType(row.college, row.type),
      note: `${row.college}: ${row.incoming ? `${row.incoming} → ` : ''}${row.code}${title ? ` ${title}` : ''}`,
      genEd: domain
    };
  });
  for (const [code, rows] of general) {
    const total = rows.reduce((sum, row) => sum + row.credits, 0);
    const parts = rows.length > 1 || rows[0].incoming ? ` (${rows.map((row) => `${row.credits}${row.incoming ? ` from ${row.incoming}` : ''}`).join(' + ')})` : '';
    notes.push(`${code} general credit: ${total} credit${total === 1 ? '' : 's'}${parts}; counts toward the 120 credits but not a specific requirement.`);
  }

  // Rejected courses, grouped by incoming course, and whether a later attempt was accepted.
  const rejected = new Map();
  for (const entry of parsed.rejected) {
    if (!entry.incoming) continue;
    rejected.set(entry.incoming, [...(rejected.get(entry.incoming) ?? []), entry.grade || 'no grade']);
  }
  const postedIncoming = new Set(parsed.rows.map((row) => row.incoming).filter(Boolean));
  for (const [incoming, grades] of rejected) {
    notes.push(`Not accepted: ${incoming} (${grades.join(', ')})${postedIncoming.has(incoming) ? '; another attempt was accepted.' : '. No credit for it.'}`);
  }
  const vccs = parsed.rows.some((row) => institutionType(row.college, row.type) === 'two-year' && (VCCS_RE.test(row.college) || row.state === 'VA'));
  return { format: parsed.format, credit, colleges, notes, fromVCCS: vccs, total: credit.reduce((sum, row) => sum + row.credits, 0) };
}
