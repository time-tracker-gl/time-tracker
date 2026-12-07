/* MCP server logic for meinGPT ↔ rpc Task Planner (no runtime imports, so it
 * can be tested outside Deno). index.ts wires it to Deno.serve + Supabase.
 *
 * Protocol: MCP "Streamable HTTP", stateless. Every POST carries one JSON-RPC
 * message (or a batch); we answer with plain application/json. Supported:
 * initialize, notifications/*, ping, tools/list, tools/call.
 *
 * Auth: a personal key ("tp_…") in `Authorization: Bearer <key>` or
 * `X-API-Key: <key>`. Only its SHA-256 hash is stored (table api_tokens). All
 * data access goes through the Db interface, which is always scoped to the
 * user the key belongs to.
 *
 * Tools (read + create only; nothing is changed, completed or deleted):
 *  - projekte_lesen   – the user's active projects
 *  - aufgaben_lesen   – open tasks, optional filters
 *  - aufgaben_anlegen – proposes tasks; they land in the app's "AI-Import" tab
 */

export interface TodoRow {
  id: string;
  title: string;
  category: string;
  project_id: string | null;
  planned_min: number;
  urgency: number;
  importance: number;
  due_date?: string | null;
  today_day?: string | null;
  customer?: string | null;
  goal?: string | null;
  deliverable?: string | null;
  checklist?: { text: string; done: boolean }[] | null;
}
export interface ProjectRow {
  id: string;
  name: string;
  category: string;
}
export interface InboxInsert {
  source: string;
  quelle: string;
  payload: Record<string, unknown>;
}
export interface Db {
  /** token row for this hash, or null (unknown key) */
  findToken(hash: string): Promise<{ id: string; user_id: string } | null>;
  touchToken(id: string): Promise<void>;
  openTodos(userId: string): Promise<TodoRow[]>;
  projects(userId: string): Promise<ProjectRow[]>;
  insertInbox(userId: string, rows: InboxInsert[]): Promise<void>;
}

const URGENCY_LABELS = ['sofort', 'max 2 Std', 'heute', '2 Tage', 'diese Woche', 'später', 'morgen'];
const URGENCY_ORDER = [0, 1, 2, 6, 3, 4, 5];
const IMPORTANCE_LABELS = ['very high', 'high', 'medium', 'low', 'very low'];
const CATEGORY_LABELS: Record<string, string> = { projekt: 'Projekt', akquise: 'Akquise', intern: 'Intern' };

const MAX_TASKS = 50;
const MAX_TITLE = 300;
const MAX_TEXT = 1000;
const MAX_ACTIVITIES = 30;
const MAX_BODY = 200_000;

const SUPPORTED_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function localISODate(tz = 'Europe/Berlin'): string {
  // en-CA formats as YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

function str(v: unknown, max: number): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}
function isoDateOrNull(v: unknown): string | null {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const [y, m, d] = v.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? v : null;
}
function oneOf(v: unknown, labels: string[]): string | undefined {
  if (typeof v !== 'string') return undefined;
  return labels.find((l) => l.toLowerCase() === v.trim().toLowerCase());
}

/* ------------------------------ tools ------------------------------ */

const TASK_SCHEMA = {
  type: 'object',
  properties: {
    titel: { type: 'string', description: 'Kurzer, konkreter Titel. Bei Kundenbezug mit Kundenname beginnen: "Kunde: Aufgabe".' },
    projekt: { type: 'string', description: 'Genau ein Projektname aus projekte_lesen; sonst weglassen.' },
    faellig_am: { type: 'string', description: 'Fälligkeit als JJJJ-MM-TT.' },
    fristigkeit: { type: 'string', enum: URGENCY_ORDER.map((u) => URGENCY_LABELS[u]), description: 'Nur ohne faellig_am.' },
    wichtigkeit: { type: 'string', enum: IMPORTANCE_LABELS },
    dauer_min: { type: 'number', description: 'Geschätzte Dauer in Minuten.' },
    kunde: { type: 'string' },
    ziel: { type: 'string' },
    ergebnisobjekt: { type: 'string' },
    aktivitaeten: { type: 'array', items: { type: 'string' } },
    notiz: { type: 'string' },
  },
  required: ['titel'],
};

export const TOOLS = [
  {
    name: 'projekte_lesen',
    description: 'Liest die aktiven Projekte des Nutzers im rpc Task Planner (Name und Kategorie). Vor aufgaben_anlegen aufrufen, um Aufgaben dem richtigen Projekt zuzuordnen.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'aufgaben_lesen',
    description: 'Liest offene Aufgaben des Nutzers im rpc Task Planner. Alle Filter sind optional und werden kombiniert.',
    inputSchema: {
      type: 'object',
      properties: {
        nur_heute: { type: 'boolean', description: 'Nur Aufgaben, die für heute vorgemerkt sind (Reiter "Heute"), in der Reihenfolge des Nutzers.' },
        faellig_bis: { type: 'string', description: 'Nur Aufgaben mit Fälligkeitsdatum bis einschließlich JJJJ-MM-TT.' },
        projekt: { type: 'string', description: 'Teil des Projektnamens.' },
        kunde: { type: 'string', description: 'Teil des Kundennamens (Feld Kunde oder Titel).' },
        suche: { type: 'string', description: 'Suchwort in Titel, Projekt oder Kunde.' },
        limit: { type: 'number', description: 'Höchstens so viele Aufgaben (Standard 50, maximal 200).' },
      },
    },
  },
  {
    name: 'aufgaben_anlegen',
    description: 'Schlägt dem Nutzer neue Aufgaben vor. Sie erscheinen im Task Planner im Reiter "AI-Import" und werden erst nach Prüfung durch den Nutzer übernommen. Höchstens 50 Aufgaben pro Aufruf.',
    inputSchema: {
      type: 'object',
      properties: {
        quelle: { type: 'string', description: 'Herkunft, z. B. "Termin BMW Steering – 07.12.2026".' },
        aufgaben: { type: 'array', items: TASK_SCHEMA, minItems: 1, maxItems: MAX_TASKS },
      },
      required: ['aufgaben'],
    },
  },
];

type ToolResult = { content: { type: 'text'; text: string }[]; structuredContent?: unknown; isError?: boolean };

function ok(data: unknown): ToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], structuredContent: data };
}
function toolError(message: string): ToolResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}

async function callTool(db: Db, userId: string, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  if (name === 'projekte_lesen') {
    const ps = await db.projects(userId);
    return ok({ projekte: ps.map((p) => ({ name: p.name, kategorie: CATEGORY_LABELS[p.category] ?? p.category })) });
  }

  if (name === 'aufgaben_lesen') {
    const today = localISODate();
    const [todos, ps] = await Promise.all([db.openTodos(userId), db.projects(userId)]);
    const pname = new Map(ps.map((p) => [p.id, p.name]));
    const lim = Math.min(Math.max(Math.floor(Number(args.limit) || 50), 1), 200);
    const proj = str(args.projekt, 200).toLowerCase();
    const kunde = str(args.kunde, 200).toLowerCase();
    const suche = str(args.suche, 200).toLowerCase();
    const bis = isoDateOrNull(args.faellig_bis);
    let rows = todos.filter((t) => t.title.trim() !== '');
    if (args.nur_heute === true) {
      rows = rows.filter((t) => t.today_day === today);
    }
    if (bis) rows = rows.filter((t) => !!t.due_date && t.due_date <= bis);
    if (proj) rows = rows.filter((t) => (pname.get(t.project_id ?? '') ?? '').toLowerCase().includes(proj));
    if (kunde) rows = rows.filter((t) => ((t.customer ?? '') + ' ' + t.title).toLowerCase().includes(kunde));
    if (suche) rows = rows.filter((t) => (t.title + ' ' + (pname.get(t.project_id ?? '') ?? '') + ' ' + (t.customer ?? '')).toLowerCase().includes(suche));
    const rank = (u: number) => { const i = URGENCY_ORDER.indexOf(u); return i < 0 ? URGENCY_ORDER.length - 1 : i; };
    rows.sort((a, b) => rank(a.urgency) + a.importance - (rank(b.urgency) + b.importance) || a.planned_min - b.planned_min);
    const out = rows.slice(0, lim).map((t) => ({
      titel: t.title,
      projekt: pname.get(t.project_id ?? '') ?? '',
      kategorie: CATEGORY_LABELS[t.category] ?? t.category,
      fristigkeit: URGENCY_LABELS[t.urgency] ?? '',
      wichtigkeit: IMPORTANCE_LABELS[t.importance] ?? '',
      dauer_min: t.planned_min,
      ...(t.due_date ? { faellig_am: t.due_date } : {}),
      ...(t.today_day === today ? { heute_vorgemerkt: true } : {}),
      ...(t.customer ? { kunde: t.customer } : {}),
      ...(t.goal ? { ziel: t.goal } : {}),
      ...(t.deliverable ? { ergebnisobjekt: t.deliverable } : {}),
      ...((t.checklist ?? []).length ? { aktivitaeten: (t.checklist ?? []).map((c) => (c.done ? '✓ ' : '') + c.text) } : {}),
    }));
    return ok({ heute: today, anzahl: out.length, gesamt_passend: rows.length, aufgaben: out });
  }

  if (name === 'aufgaben_anlegen') {
    const list = Array.isArray(args.aufgaben) ? args.aufgaben : null;
    if (!list || list.length === 0) return toolError('"aufgaben" muss eine nicht leere Liste sein.');
    if (list.length > MAX_TASKS) return toolError(`Höchstens ${MAX_TASKS} Aufgaben pro Aufruf.`);
    const quelle = str(args.quelle, 200);
    const rows: InboxInsert[] = [];
    const skipped: number[] = [];
    list.forEach((raw, i) => {
      const a = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
      const titel = str(a.titel, MAX_TITLE);
      if (!titel) { skipped.push(i + 1); return; }
      const payload: Record<string, unknown> = { titel };
      const projekt = str(a.projekt, 200); if (projekt) payload.projekt = projekt;
      const due = isoDateOrNull(a.faellig_am); if (due) payload.faellig_am = due;
      const fr = oneOf(a.fristigkeit, URGENCY_LABELS); if (fr) payload.fristigkeit = fr;
      const wi = oneOf(a.wichtigkeit, IMPORTANCE_LABELS); if (wi) payload.wichtigkeit = wi;
      const dm = Number(a.dauer_min); if (Number.isFinite(dm) && dm > 0) payload.dauer_min = Math.min(Math.round(dm), 24 * 60);
      for (const [k, max] of [['kunde', 200], ['ziel', MAX_TEXT], ['ergebnisobjekt', MAX_TEXT], ['notiz', MAX_TEXT]] as const) {
        const v = str(a[k], max); if (v) payload[k] = v;
      }
      if (Array.isArray(a.aktivitaeten)) {
        const acts = a.aktivitaeten.map((x) => str(x, MAX_TITLE)).filter((x) => x !== '').slice(0, MAX_ACTIVITIES);
        if (acts.length) payload.aktivitaeten = acts;
      }
      rows.push({ source: 'meinGPT', quelle, payload });
    });
    if (rows.length === 0) return toolError('Keine Aufgabe mit Titel erhalten.');
    await db.insertInbox(userId, rows);
    return ok({
      angelegt: rows.length,
      ...(skipped.length ? { uebersprungen_ohne_titel: skipped } : {}),
      hinweis: 'Die Aufgaben liegen im Task Planner im Reiter "AI-Import" und werden nach Prüfung durch den Nutzer übernommen.',
    });
  }

  return toolError(`Unbekanntes Werkzeug: ${name}`);
}

/* ------------------------------ JSON-RPC ------------------------------ */

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };

function rpcResult(id: Rpc['id'], result: unknown) {
  return { jsonrpc: '2.0', id: id ?? null, result };
}
function rpcError(id: Rpc['id'], code: number, message: string) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

async function handleMessage(db: Db, userId: string, msg: Rpc): Promise<unknown | null> {
  if (!msg || typeof msg !== 'object' || typeof msg.method !== 'string') return rpcError(msg?.id, -32600, 'Invalid Request');
  const isNotification = msg.id === undefined || msg.id === null;
  if (isNotification) return null; // notifications/initialized etc. need no answer
  switch (msg.method) {
    case 'initialize': {
      const asked = String(msg.params?.protocolVersion ?? '');
      return rpcResult(msg.id, {
        protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : SUPPORTED_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'rpc-taskplanner', version: '1.0.0' },
        instructions: 'Werkzeuge für den rpc Task Planner: Projekte und offene Aufgaben lesen, neue Aufgaben vorschlagen (landen im Reiter "AI-Import").',
      });
    }
    case 'ping':
      return rpcResult(msg.id, {});
    case 'tools/list':
      return rpcResult(msg.id, { tools: TOOLS });
    case 'tools/call': {
      const name = String(msg.params?.name ?? '');
      const args = (msg.params?.arguments && typeof msg.params.arguments === 'object' ? msg.params.arguments : {}) as Record<string, unknown>;
      try {
        return rpcResult(msg.id, await callTool(db, userId, name, args));
      } catch (e) {
        console.error('tool failed', name, e);
        return rpcResult(msg.id, toolError('Interner Fehler beim Ausführen des Werkzeugs.'));
      }
    }
    default:
      return rpcError(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-api-key, content-type, mcp-protocol-version, mcp-session-id',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
};

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...CORS, ...extra } });
}

/** Extract the personal key from the request headers. */
export function readKey(req: Request): string | null {
  const x = req.headers.get('x-api-key');
  if (x && x.trim()) return x.trim();
  const auth = req.headers.get('authorization') ?? '';
  const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
  return m ? m[1].trim() : null;
}

export async function handle(req: Request, db: Db): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  // stateless server: no server-initiated stream
  if (req.method === 'GET' || req.method === 'DELETE') return new Response('Method Not Allowed', { status: 405, headers: { ...CORS, Allow: 'POST' } });
  if (req.method !== 'POST') return new Response('Method Not Allowed', { status: 405, headers: CORS });

  const key = readKey(req);
  if (!key || !/^tp_[a-f0-9]{32,128}$/.test(key)) {
    return json(rpcError(null, -32001, 'Unauthorized: persönlicher Schlüssel fehlt oder ist ungültig.'), 401, { 'WWW-Authenticate': 'Bearer' });
  }
  const token = await db.findToken(await sha256Hex(key));
  if (!token) return json(rpcError(null, -32001, 'Unauthorized: Schlüssel unbekannt oder gesperrt.'), 401, { 'WWW-Authenticate': 'Bearer' });

  const text = await req.text();
  if (text.length > MAX_BODY) return json(rpcError(null, -32600, 'Request too large'), 413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json(rpcError(null, -32700, 'Parse error'), 400);
  }

  // best effort, never blocks the answer
  db.touchToken(token.id).catch(() => {});

  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((m) => handleMessage(db, token.user_id, m as Rpc)))).filter((r) => r !== null);
    return out.length ? json(out) : new Response(null, { status: 202, headers: CORS });
  }
  const res = await handleMessage(db, token.user_id, body as Rpc);
  return res === null ? new Response(null, { status: 202, headers: CORS }) : json(res);
}
