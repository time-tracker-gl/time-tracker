import { supabase } from './supabase';
import type { ApiToken, ChecklistItem, InboxItem, DaySegment, GoalPref, Initiative, Priority, Project, Segment, Todo, TodoCategory, TodoLogEntry } from '../types';

/** Fold an unknown stored value to a known priority (default medium). */
function safePriority(p: unknown): Priority {
  return p === 'high' || p === 'low' ? p : 'medium';
}

/** Local (not UTC) date as YYYY-MM-DD, used as the booking "day". */
export function localISODate(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

interface DbProject {
  id: string;
  code: string | null;
  name: string;
  color: string;
  category?: string | null;
  sort?: number | null;
  archived?: boolean | null;
}
interface DbSegment {
  id: string;
  pid: string;
  start_min: number;
  end_min: number;
  activity: string | null;
  planned_end?: number | null;
  checklist?: ChecklistItem[] | null;
  todo_id?: string | null;
}
interface DbDaySegment extends DbSegment {
  day: string;
}

function mapSegment(s: DbSegment): Segment {
  return {
    id: s.id,
    pid: s.pid,
    start: s.start_min,
    end: s.end_min,
    activity: s.activity ?? '',
    plannedEnd: s.planned_end ?? null,
    checklist: s.checklist ?? [],
    todoId: s.todo_id ?? null,
  };
}

export async function loadProjects(): Promise<Project[]> {
  if (!supabase) return [];
  // select('*') so newer columns (category, sort) don't break loading on older DBs
  const { data, error } = await supabase
    .from('projects')
    .select('*')
    .order('created_at', { ascending: true });
  if (error) throw error;
  return (data as DbProject[]).map((p) => ({
    id: p.id,
    code: p.code ?? '',
    name: p.name,
    color: p.color,
    category: (p.category ?? 'projekt') as TodoCategory,
    sort: p.sort ?? 0,
    archived: p.archived ?? false,
  }));
}

export async function loadSegments(day: string): Promise<Segment[]> {
  if (!supabase) return [];
  // select('*') so newer columns (planned_end, checklist, todo_id) don't break loading
  const { data, error } = await supabase
    .from('segments')
    .select('*')
    .eq('day', day)
    .order('start_min', { ascending: true });
  if (error) throw error;
  return (data as DbSegment[]).map(mapSegment);
}

/** Load all bookings between `fromDay` and `toDay` (inclusive), each tagged
 *  with its `day`. Used by the aggregated Reporting views. */
export async function loadSegmentsRange(fromDay: string, toDay: string): Promise<DaySegment[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from('segments')
    .select('*')
    .gte('day', fromDay)
    .lte('day', toDay)
    .order('day', { ascending: true })
    .order('start_min', { ascending: true });
  if (error) throw error;
  return (data as DbDaySegment[]).map((s) => ({ ...mapSegment(s), day: s.day }));
}

export async function seedDefaultProjects(defaults: Project[]): Promise<void> {
  if (!supabase || defaults.length === 0) return;
  const { error } = await supabase
    .from('projects')
    .insert(defaults.map((p) => ({ id: p.id, code: p.code ?? '', name: p.name, color: p.color, category: p.category, sort: p.sort, archived: p.archived ?? false })));
  if (error) throw error;
}

/** Replace the user's projects with the given list (upsert + delete removed). */
export async function syncProjects(projects: Project[]): Promise<void> {
  if (!supabase) return;
  const { data: existing, error: selErr } = await supabase.from('projects').select('id');
  if (selErr) throw selErr;
  const keep = new Set(projects.map((p) => p.id));
  const toDelete = (existing as { id: string }[]).map((r) => r.id).filter((id) => !keep.has(id));
  if (toDelete.length) {
    const { error } = await supabase.from('projects').delete().in('id', toDelete);
    if (error) throw error;
  }
  if (projects.length) {
    const { error } = await supabase
      .from('projects')
      .upsert(projects.map((p) => ({ id: p.id, code: p.code ?? '', name: p.name, color: p.color, category: p.category, sort: p.sort, archived: p.archived ?? false })));
    if (error) throw error;
  }
}

/** Replace the user's bookings for `day` with the given list.
 *  Upsert happens before delete so a failed upsert never loses existing rows. */
export async function syncSegments(day: string, segments: Segment[]): Promise<void> {
  if (!supabase) return;
  if (segments.length) {
    const { error } = await supabase.from('segments').upsert(
      segments.map((s) => ({
        id: s.id,
        pid: s.pid,
        day,
        start_min: s.start,
        end_min: s.end,
        activity: s.activity,
        planned_end: s.plannedEnd ?? null,
        checklist: s.checklist ?? [],
        todo_id: s.todoId ?? null,
      })),
    );
    if (error) throw error;
  }
  const { data: existing, error: selErr } = await supabase.from('segments').select('id').eq('day', day);
  if (selErr) throw selErr;
  const keep = new Set(segments.map((s) => s.id));
  const toDelete = (existing as { id: string }[]).map((r) => r.id).filter((id) => !keep.has(id));
  if (toDelete.length) {
    const { error } = await supabase.from('segments').delete().in('id', toDelete);
    if (error) throw error;
  }
}

interface DbInitiative {
  id: string;
  goal_id: string;
  name: string;
  description?: string | null;
  priority?: string | null;
  sort?: number | null;
  archived?: boolean | null;
}

export async function loadInitiatives(): Promise<Initiative[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from('initiatives')
    .select('*')
    .order('created_at', { ascending: true });
  if (error) throw error;
  return (data as DbInitiative[]).map((i) => ({
    id: i.id,
    goalId: i.goal_id,
    name: i.name,
    description: i.description ?? '',
    priority: safePriority(i.priority),
    sort: i.sort ?? 0,
    archived: i.archived ?? false,
  }));
}

/** Replace the user's initiatives with the given list (upsert + delete removed). */
export async function syncInitiatives(initiatives: Initiative[]): Promise<void> {
  if (!supabase) return;
  if (initiatives.length) {
    const { error } = await supabase
      .from('initiatives')
      .upsert(initiatives.map((i) => ({ id: i.id, goal_id: i.goalId, name: i.name, description: i.description, priority: i.priority, sort: i.sort, archived: i.archived ?? false })));
    if (error) throw error;
  }
  const { data: existing, error: selErr } = await supabase.from('initiatives').select('id');
  if (selErr) throw selErr;
  const keep = new Set(initiatives.map((i) => i.id));
  const toDelete = (existing as { id: string }[]).map((r) => r.id).filter((id) => !keep.has(id));
  if (toDelete.length) {
    const { error } = await supabase.from('initiatives').delete().in('id', toDelete);
    if (error) throw error;
  }
}

interface DbGoalPref {
  goal_id: string;
  priority?: string | null;
}

export async function loadGoalPrefs(): Promise<GoalPref[]> {
  if (!supabase) return [];
  const { data, error } = await supabase.from('goal_prefs').select('*');
  if (error) throw error;
  return (data as DbGoalPref[]).map((g) => ({ goalId: g.goal_id, priority: safePriority(g.priority) }));
}

/** Upsert the user's per-goal settings (prefs are never deleted, only changed). */
export async function syncGoalPrefs(prefs: GoalPref[]): Promise<void> {
  if (!supabase || prefs.length === 0) return;
  const { error } = await supabase
    .from('goal_prefs')
    .upsert(prefs.map((g) => ({ goal_id: g.goalId, priority: g.priority })), { onConflict: 'user_id,goal_id' });
  if (error) throw error;
}

interface DbTodo {
  id: string;
  title: string;
  description?: string | null;
  category: string;
  project_id: string | null;
  planned_min: number;
  actual_min?: number | null;
  completed_at?: string | null;
  urgency: number;
  importance: number;
  drawing?: string | null;
  photo?: string | null;
  zug?: boolean | null;
  archived?: boolean | null;
  checklist?: ChecklistItem[] | null;
  log?: TodoLogEntry[] | null;
  initiative_id?: string | null;
  today_day?: string | null;
  today_sort?: number | null;
  due_date?: string | null;
  due_added?: string | null;
  goal?: string | null;
  deliverable?: string | null;
  customer?: string | null;
  focused_at?: string | null;
}

export async function loadTodos(): Promise<Todo[]> {
  if (!supabase) return [];
  // select('*') so an as-yet-missing `drawing` column doesn't break loading
  const { data, error } = await supabase.from('todos').select('*').order('created_at', { ascending: true });
  if (error) throw error;
  return (data as DbTodo[]).map((t) => ({
    id: t.id,
    title: t.title,
    description: t.description ?? '',
    category: t.category as TodoCategory,
    projectId: t.project_id,
    plannedMin: t.planned_min,
    actualMin: t.actual_min ?? null,
    completedAt: t.completed_at ?? null,
    urgency: t.urgency,
    importance: t.importance,
    drawing: t.drawing ?? null,
    photo: t.photo ?? null,
    zug: t.zug ?? false,
    archived: t.archived ?? false,
    checklist: t.checklist ?? [],
    log: t.log ?? [],
    initiativeId: t.initiative_id ?? null,
    todayDay: t.today_day ?? null,
    todaySort: t.today_sort ?? null,
    dueDate: t.due_date ?? null,
    dueAddedOn: t.due_added ?? null,
    goal: t.goal ?? '',
    deliverable: t.deliverable ?? '',
    customer: t.customer ?? '',
    focusedAt: t.focused_at ?? null,
  }));
}

/** Replace the user's todos with the given list (upsert + delete removed). */
export async function syncTodos(todos: Todo[]): Promise<void> {
  if (!supabase) return;
  const { data: existing, error: selErr } = await supabase.from('todos').select('id');
  if (selErr) throw selErr;
  const keep = new Set(todos.map((t) => t.id));
  const toDelete = (existing as { id: string }[]).map((r) => r.id).filter((id) => !keep.has(id));
  if (toDelete.length) {
    const { error } = await supabase.from('todos').delete().in('id', toDelete);
    if (error) throw error;
  }
  if (todos.length) {
    let rows: Record<string, unknown>[] = todos.map((t) => ({
      id: t.id,
      title: t.title,
      description: t.description ?? '',
      category: t.category,
      project_id: t.projectId,
      planned_min: t.plannedMin,
      actual_min: t.actualMin ?? null,
      completed_at: t.completedAt ?? null,
      urgency: t.urgency,
      importance: t.importance,
      drawing: t.drawing,
      photo: t.photo ?? null,
      zug: t.zug,
      archived: t.archived,
      checklist: t.checklist ?? [],
      log: t.log ?? [],
      initiative_id: t.initiativeId ?? null,
      today_day: t.todayDay ?? null,
      today_sort: t.todaySort ?? null,
      due_date: t.dueDate ?? null,
      due_added: t.dueAddedOn ?? null,
      goal: t.goal ?? '',
      deliverable: t.deliverable ?? '',
      customer: t.customer ?? '',
      focused_at: t.focusedAt ?? null,
    }));
    let { error } = await supabase.from('todos').upsert(rows);
    // On a DB that predates newer columns (photo, log): drop the missing column
    // named in the "42703 undefined_column" error and retry, so saving keeps working.
    for (let attempt = 0; attempt < 12 && error && error.code === '42703'; attempt++) {
      const m = /column (?:"?todos"?\.)?"?(\w+)"?/i.exec(error.message);
      if (!m) break;
      const col = m[1];
      rows = rows.map((r) => { const { [col]: _drop, ...rest } = r; return rest; });
      ({ error } = await supabase.from('todos').upsert(rows));
    }
    if (error) throw error;
  }
}

/* ---------- AI-Import (ai_inbox) ---------- */

interface DbInbox {
  id: string;
  source?: string | null;
  quelle?: string | null;
  payload: unknown;
  created_at: string;
}

export async function loadInbox(): Promise<InboxItem[]> {
  if (!supabase) return [];
  const { data, error } = await supabase.from('ai_inbox').select('*').order('created_at', { ascending: true });
  if (error) throw error;
  return (data as DbInbox[]).map((r) => ({ id: r.id, source: r.source ?? '', quelle: r.quelle ?? '', payload: r.payload, createdAt: r.created_at }));
}

export async function insertInbox(items: InboxItem[]): Promise<void> {
  if (!supabase || items.length === 0) return;
  const { error } = await supabase
    .from('ai_inbox')
    .insert(items.map((i) => ({ id: i.id, source: i.source, quelle: i.quelle, payload: i.payload })));
  if (error) throw error;
}

export async function deleteInbox(ids: string[]): Promise<void> {
  if (!supabase || ids.length === 0) return;
  const { error } = await supabase.from('ai_inbox').delete().in('id', ids);
  if (error) throw error;
}

/* ---------- meinGPT access keys (api_tokens) ---------- */

interface DbToken {
  id: string;
  name: string;
  token_hint?: string | null;
  created_at: string;
  last_used_at?: string | null;
}

export async function loadTokens(): Promise<ApiToken[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from('api_tokens')
    .select('id, name, token_hint, created_at, last_used_at')
    .order('created_at', { ascending: false });
  if (error) throw error;
  return (data as DbToken[]).map((t) => ({ id: t.id, name: t.name, hint: t.token_hint ?? '', createdAt: t.created_at, lastUsedAt: t.last_used_at ?? null }));
}

/** Create a new random key; only its SHA-256 hash is stored. Returns the key
 *  itself once, for the user to copy into meinGPT. */
export async function createToken(name: string): Promise<string> {
  if (!supabase) throw new Error('Keine Datenbankverbindung.');
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const key = 'tp_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  const hash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  const { error } = await supabase.from('api_tokens').insert({ name, token_hash: hash, token_hint: key.slice(0, 7) });
  if (error) throw error;
  return key;
}

export async function deleteToken(id: string): Promise<void> {
  if (!supabase) return;
  const { error } = await supabase.from('api_tokens').delete().eq('id', id);
  if (error) throw error;
}
