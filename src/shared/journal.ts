/**
 * Parser for `.review/journal.md`, the append-only decision journal a coding
 * agent keeps while it works. The format is defined in
 * agent-instructions/review-journal.md: every entry is a level-2 heading
 *
 *   ## [D3] decision | 2026-12-07T11:02Z | Short title
 *
 * followed by `- Label: value` fields and free text.
 */

export type JournalEntryType = 'request' | 'change' | 'decision' | 'dead-end' | 'risk' | 'map' | 'note';

export interface JournalEntry {
  id: string;
  type: JournalEntryType;
  timestamp: string | null;
  title: string;
  /** Field labels are lower-cased: fields.why, fields.alternatives, fields.files ... */
  fields: Record<string, string>;
  /** Everything under the heading, verbatim. */
  body: string;
}

export interface Journal {
  entries: JournalEntry[];
  /** Text before the first entry. */
  preamble: string;
}

const HEADING_RE = /^##\s+\[([A-Za-z]{1,3}\d+)\]\s*(.*)$/;
const FIELD_RE = /^[-*]\s+\**([A-Za-z][A-Za-z /-]{0,40}?)\**:\**\s*(.*)$/;

const TYPE_BY_PREFIX: Record<string, JournalEntryType> = { R: 'request', C: 'change', D: 'decision', X: 'dead-end', K: 'risk', M: 'map' };
const TYPE_ALIASES: Record<string, JournalEntryType> = {
  request: 'request',
  change: 'change',
  'scope-change': 'change',
  clarification: 'change',
  pivot: 'change',
  decision: 'decision',
  'dead-end': 'dead-end',
  deadend: 'dead-end',
  risk: 'risk',
  shortcut: 'risk',
  todo: 'risk',
  map: 'map',
  note: 'note',
};

export function parseJournal(markdown: string): Journal {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const entries: JournalEntry[] = [];
  const preamble: string[] = [];
  let current: { entry: JournalEntry; body: string[] } | null = null;
  let inFence = false;

  const close = () => {
    if (!current) return;
    current.entry.body = current.body.join('\n').trim();
    current.entry.fields = parseFields(current.body);
    entries.push(current.entry);
    current = null;
  };

  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    const m = inFence ? null : HEADING_RE.exec(line);
    if (m) {
      close();
      const id = m[1]!.toUpperCase();
      const parts = m[2]!.split('|').map((p) => p.trim());
      const typeWord = (parts[0] ?? '').toLowerCase();
      const type = TYPE_ALIASES[typeWord] ?? TYPE_BY_PREFIX[id[0]!] ?? 'note';
      // Tolerate a missing type or timestamp: "## [D1] Title" still parses.
      const rest = TYPE_ALIASES[typeWord] ? parts.slice(1) : parts;
      const hasTime = rest.length > 0 && /^\d{4}-\d{2}-\d{2}/.test(rest[0]!);
      const timestamp = hasTime ? rest[0]! : null;
      const title = (hasTime ? rest.slice(1) : rest).join(' | ');
      current = { entry: { id, type, timestamp, title, fields: {}, body: '' }, body: [] };
      continue;
    }
    if (current) current.body.push(line);
    else preamble.push(line);
  }
  close();
  return { entries, preamble: preamble.join('\n').trim() };
}

function parseFields(body: string[]): Record<string, string> {
  const fields: Record<string, string> = {};
  let key: string | null = null;
  for (const line of body) {
    const m = FIELD_RE.exec(line);
    if (m) {
      key = m[1]!.trim().toLowerCase();
      fields[key] = m[2]!.trim();
    } else if (key && /^\s{2,}\S/.test(line)) {
      fields[key] = `${fields[key]} ${line.trim()}`.trim();
    } else if (line.trim() === '' || /^\S/.test(line)) {
      key = null;
    }
  }
  return fields;
}

export function entriesOfType(journal: Journal, ...types: JournalEntryType[]): JournalEntry[] {
  return journal.entries.filter((e) => types.includes(e.type));
}

/** Entries relevant to a set of files or explicitly referenced by ID. */
export function relevantEntries(journal: Journal, refs: string[], files: string[]): JournalEntry[] {
  const wanted = new Set(refs.map((r) => r.toUpperCase()));
  const names = files.map((f) => f.toLowerCase());
  return journal.entries.filter((e) => {
    if (wanted.has(e.id)) return true;
    if (e.type === 'request') return false;
    const haystack = `${e.fields.files ?? ''}`.toLowerCase();
    return haystack !== '' && names.some((f) => haystack.includes(f) || haystack.includes(f.split('/').pop()!));
  });
}

export function renderEntry(e: JournalEntry): string {
  const head = `## [${e.id}] ${e.type}${e.timestamp ? ` | ${e.timestamp}` : ''}${e.title ? ` | ${e.title}` : ''}`;
  return `${head}\n${e.body}`.trim();
}
