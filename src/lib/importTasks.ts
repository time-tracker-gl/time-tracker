/** Import of tasks produced by an external AI (e.g. from a meeting transcript).
 *  The AI is given a template (buildImportPrompt) and answers with a JSON block;
 *  parseImport finds that block in the pasted answer and validates every field,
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

/** Find the JSON object in a pasted AI answer (may be wrapped in prose or a
 *  ```json fence) and validate it. Throws an Error with a user-facing message. */
export function parseImport(
  text: string,
  labels: { urgency: readonly string[]; importance: readonly string[]; durations: readonly number[] },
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
  for (const raw of (obj.aufgaben as ImportTaskRaw[]).slice(0, MAX_TASKS)) {
    if (!raw || typeof raw !== 'object') continue;
    const title = str(raw.titel, MAX_TITLE);
    if (!title) continue;
    tasks.push({
      title,
      projectName: str(raw.projekt, 200),
      dueDate: isoDateOrNull(raw.faellig_am),
      urgency: indexOfLabel(raw.fristigkeit, labels.urgency),
      importance: indexOfLabel(raw.wichtigkeit, labels.importance),
      plannedMin: nearest(raw.dauer_min, labels.durations),
      customer: str(raw.kunde, 200),
      goal: str(raw.ziel, MAX_TEXT),
      deliverable: str(raw.ergebnisobjekt, MAX_TEXT),
      activities: Array.isArray(raw.aktivitaeten)
        ? raw.aktivitaeten.map((a) => str(a, MAX_TITLE)).filter((a) => a !== '').slice(0, MAX_ACTIVITIES)
        : [],
      note: str(raw.notiz, MAX_TEXT),
    });
  }
  if (tasks.length === 0) throw new Error('Der Datenblock enthält keine Aufgaben mit Titel.');
  return { source: str(obj.quelle, 200), tasks };
}

/** The instruction the user hands to the external AI together with the transcript. */
export function buildImportPrompt(opts: {
  today: string;
  projects: string[];
  urgency: readonly string[];
  importance: readonly string[];
}): string {
  const example = {
    version: 1,
    quelle: 'Termin <Kunde/Thema> <Datum>',
    aufgaben: [
      {
        titel: 'Kurzer, konkreter Titel der Aufgabe',
        projekt: opts.projects[0] ?? '',
        faellig_am: opts.today,
        fristigkeit: 'diese Woche',
        wichtigkeit: 'high',
        dauer_min: 30,
        kunde: 'Firma – Ansprechpartner',
        ziel: 'Was soll erreicht werden?',
        ergebnisobjekt: 'Was liegt am Ende vor?',
        aktivitaeten: ['Schritt 1', 'Schritt 2'],
        notiz: 'Wichtiger Kontext aus dem Termin',
      },
    ],
  };
  return [
    'Du bekommst unten das Transkript eines Termins. Finde alle Aufgaben, die ICH erledigen soll (nicht die anderer Teilnehmender).',
    'Antworte ausschließlich mit einem JSON-Block in genau diesem Format:',
    '',
    '```json',
    JSON.stringify(example, null, 2),
    '```',
    '',
    'Regeln:',
    '- Pflichtfeld ist nur "titel". Alle anderen Felder weglassen, wenn das Transkript dazu nichts hergibt.',
    `- "projekt": genau einer dieser Namen, sonst leer lassen: ${opts.projects.map((p) => `"${p}"`).join(', ')}`,
    `- "faellig_am": nur wenn ein konkreter Termin genannt ist, Format JJJJ-MM-TT. Heute ist ${opts.today}.`,
    `- "fristigkeit" (nur ohne faellig_am): eines von ${opts.urgency.map((u) => `"${u}"`).join(', ')}`,
    `- "wichtigkeit": eines von ${opts.importance.map((w) => `"${w}"`).join(', ')}`,
    '- "dauer_min": geschätzte Dauer in Minuten.',
    '- "aktivitaeten": nur wenn konkrete Teilschritte besprochen wurden.',
    '',
    'Transkript:',
    '',
  ].join('\n');
}
