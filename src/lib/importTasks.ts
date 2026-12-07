/** Import of tasks produced by an external AI (e.g. from a meeting transcript).
 *  The AI (e.g. the meinGPT skill) answers with a JSON block; parseImport finds that block in the pasted answer and validates every field,
 *  so nothing malformed or oversized reaches the task list. */

export interface ImportTaskRaw {
  titel?: unknown;
  projekt?: unknown;
  faellig_am?: unknown;
  fristigkeit?: unknown;
  wichtigkeit?: unknown;
  dauer_min?: unknown;
  kunde?: unknown;
  ziel?: unknown;
  ergebnisobjekt?: unknown;
  aktivitaeten?: unknown;
  notiz?: unknown;
}

/** A validated import candidate (fields already folded to known values). */
export interface ImportCandidate {
  title: string;
  /** project name as written by the AI ('' = none) */
  projectName: string;
  dueDate: string | null;
  /** urgency option id, null = not given */
  urgency: number | null;
  /** importance 0..4, null = not given */
  importance: number | null;
  plannedMin: number | null;
  customer: string;
  goal: string;
  deliverable: string;
  activities: string[];
  note: string;
}

export interface ImportResult {
  source: string;
  tasks: ImportCandidate[];
}

const MAX_TASKS = 50;
const MAX_TITLE = 300;
const MAX_TEXT = 1000;
const MAX_ACTIVITIES = 30;

function str(v: unknown, max: number): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

/** A real calendar date in YYYY-MM-DD form, else null. */
function isoDateOrNull(v: unknown): string | null {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const [y, m, d] = v.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? v : null;
}

function indexOfLabel(v: unknown, labels: readonly string[]): number | null {
  if (typeof v !== 'string') return null;
  const k = labels.findIndex((l) => l.toLowerCase() === v.trim().toLowerCase());
  return k < 0 ? null : k;
}

function nearest(v: unknown, options: readonly number[]): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  return options.reduce((best, o) => (Math.abs(o - n) < Math.abs(best - n) ? o : best), options[0]);
}

type Labels = { urgency: readonly string[]; importance: readonly string[]; durations: readonly number[] };

/** Validate one task in the import format; null when it has no title. */
export function candidateFromRaw(raw: unknown, labels: Labels): ImportCandidate | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as ImportTaskRaw;
  const title = str(r.titel, MAX_TITLE);
  if (!title) return null;
  return {
    title,
    projectName: str(r.projekt, 200),
    dueDate: isoDateOrNull(r.faellig_am),
    urgency: indexOfLabel(r.fristigkeit, labels.urgency),
    importance: indexOfLabel(r.wichtigkeit, labels.importance),
    plannedMin: nearest(r.dauer_min, labels.durations),
    customer: str(r.kunde, 200),
    goal: str(r.ziel, MAX_TEXT),
    deliverable: str(r.ergebnisobjekt, MAX_TEXT),
    activities: Array.isArray(r.aktivitaeten)
      ? r.aktivitaeten.map((a) => str(a, MAX_TITLE)).filter((a) => a !== '').slice(0, MAX_ACTIVITIES)
      : [],
    note: str(r.notiz, MAX_TEXT),
  };
}

/** Find the JSON object in a pasted AI answer (may be wrapped in prose or a
 *  ```json fence) and validate it. Throws an Error with a user-facing message. */
export function parseImport(
  text: string,
  labels: Labels,
): ImportResult {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('Kein Datenblock gefunden. Bitte die komplette Antwort der KI einfügen.');
  let data: unknown;
  try {
    data = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new Error('Der Datenblock ist nicht lesbar. Bitte die KI bitten, nur das vorgegebene Format zu liefern.');
  }
  const obj = data as { quelle?: unknown; aufgaben?: unknown };
  if (!obj || typeof obj !== 'object' || !Array.isArray(obj.aufgaben)) {
    throw new Error('Im Datenblock fehlt die Liste „aufgaben“.');
  }
  const tasks: ImportCandidate[] = [];
  for (const raw of (obj.aufgaben as unknown[]).slice(0, MAX_TASKS)) {
    const c = candidateFromRaw(raw, labels);
    if (c) tasks.push(c);
  }
  if (tasks.length === 0) throw new Error('Der Datenblock enthält keine Aufgaben mit Titel.');
  return { source: str(obj.quelle, 200), tasks };
}

/** Back to the import format (for storing a validated candidate in the inbox). */
export function candidateToPayload(c: ImportCandidate, labels: Labels): Record<string, unknown> {
  const p: Record<string, unknown> = { titel: c.title };
  if (c.projectName) p.projekt = c.projectName;
  if (c.dueDate) p.faellig_am = c.dueDate;
  if (c.urgency !== null) p.fristigkeit = labels.urgency[c.urgency];
  if (c.importance !== null) p.wichtigkeit = labels.importance[c.importance];
  if (c.plannedMin) p.dauer_min = c.plannedMin;
  if (c.customer) p.kunde = c.customer;
  if (c.goal) p.ziel = c.goal;
  if (c.deliverable) p.ergebnisobjekt = c.deliverable;
  if (c.activities.length) p.aktivitaeten = c.activities;
  if (c.note) p.notiz = c.note;
  return p;
}
