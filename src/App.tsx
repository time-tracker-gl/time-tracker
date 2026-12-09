import { Fragment, useEffect, useRef, useState, type ChangeEvent, type CSSProperties } from 'react';
import type { ApiToken, ChecklistItem, Gap, InboxItem, GoalPref, Initiative, Priority, Project, ReportPeriod, Segment, Tab, TileLayout, Todo, TodoCategory, TodoLogEntry } from './types';
import { C, PALETTE } from './theme';
import { fmtClock, fmtDur, nowMinutes } from './lib/time';
import { periodRange } from './lib/aggregate';
import { isSupabaseConfigured, supabase, supabaseUrl } from './lib/supabase';
import { candidateFromRaw, candidateToPayload, parseImport, type ImportCandidate } from './lib/importTasks';
import { Login } from './components/Login';
import { SetPassword } from './components/SetPassword';
import {
  createToken,
  deleteInbox,
  deleteToken,
  insertInbox,
  loadInbox,
  loadTokens,
  loadGoalPrefs,
  loadInitiatives,
  loadProjects,
  loadSegments,
  loadTodos,
  localISODate,
  seedDefaultProjects,
  syncGoalPrefs,
  syncInitiatives,
  syncProjects,
  syncSegments,
  syncTodos,
} from './lib/repo';

/** Daily-Task option labels (ascending order = ascending value). */
const DURATION_OPTIONS = [2, 5, 15, 20, 30, 45, 60];
/** Index = stored urgency value. Values are stable IDs – new options are
 *  appended here and slotted into URGENCY_ORDER, so existing tasks keep their
 *  stored numbers ('morgen' = 6 came after 'später' = 5). */
const URGENCY_LABELS = ['sofort', 'max 2 Std', 'heute', '2 Tage', 'diese Woche', 'später', 'morgen'];
/** Semantic order of the urgency values (soonest first) – drives the pills in
 *  the editor, the Frist column and the priority. */
const URGENCY_ORDER = [0, 1, 2, 6, 3, 4, 5];
/** Rank of an urgency value within URGENCY_ORDER (0 = most urgent). */
function urgencyRank(u: number): number {
  const i = URGENCY_ORDER.indexOf(u);
  return i < 0 ? URGENCY_ORDER.length - 1 : i;
}
/** Whole days from `today` to `due` (both YYYY-MM-DD, local); negative = overdue. */
function daysUntil(due: string, today: string): number {
  const [y1, m1, d1] = today.split('-').map(Number);
  const [y2, m2, d2] = due.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}
/** Urgency option derived from a due date: overdue → sofort, due today →
 *  heute, tomorrow → morgen, in 2 days → 2 Tage, within a week → diese Woche,
 *  otherwise später. */
function urgencyForDue(due: string, today: string): number {
  const d = daysUntil(due, today);
  if (d < 0) return 0;
  if (d === 0) return 2;
  if (d === 1) return 6;
  if (d === 2) return 3;
  if (d <= 7) return 4;
  return 5;
}
/** Small "fällig …" line under a task title; red when overdue. */
function DueBadge({ due, today }: { due: string | null | undefined; today: string }) {
  if (!due) return null;
  const d = daysUntil(due, today);
  const overdue = d < 0;
  const text = overdue ? `überfällig seit ${fmtDayShort(due)}` : d === 0 ? 'fällig heute' : `fällig ${fmtDayShort(due)}`;
  return (
    <div style={{ fontSize: 11, fontWeight: 700, color: overdue ? C.critical : C.accent2, marginTop: 2 }}>📅 {text}</div>
  );
}
const IMPORTANCE_LABELS = ['very high', 'high', 'medium', 'low', 'very low'];
const CATEGORY_LABELS: Record<TodoCategory, string> = {
  projekt: 'Projekt',
  akquise: 'Akquise',
  intern: 'Intern',
};
const TASK_CATEGORIES: TodoCategory[] = ['projekt', 'akquise', 'intern'];
/** Type guard + fallback helper so a task can never fall outside the three known
 *  categories (which would make it invisible in the grouped lists). */
function isCategory(c: unknown): c is TodoCategory {
  return typeof c === 'string' && (TASK_CATEGORIES as string[]).includes(c);
}
function safeCategory(c: unknown): TodoCategory {
  return isCategory(c) ? c : 'projekt';
}

function safePriority(p: unknown): Priority {
  return p === 'high' || p === 'low' ? p : 'medium';
}


interface AppState {
  projects: Project[];
  segments: Segment[];
  todos: Todo[];
  initiatives: Initiative[];
  goalPrefs: GoalPref[];
  activeId: string | null;
  paused: boolean;
  pausedPid: string | null;
  tab: Tab;
  sheetSegId: string | null;
  tileLayout: TileLayout;
  fillGap: Gap | null;
  reportPeriod: ReportPeriod;
  custFrom: string;
  custTo: string;
}

const SEED_PROJECTS: Project[] = [
  { id: 'p1', code: 'EOS-01', name: 'EOS Rollout', color: '#2B5FAE', category: 'projekt', sort: 0 },
  { id: 'p2', code: 'E2E-04', name: 'E2E Training', color: '#E8772E', category: 'projekt', sort: 1 },
  { id: 'p3', code: 'STG-07', name: 'Stahlgruber CRM', color: '#2E8B3D', category: 'projekt', sort: 2 },
  { id: 'p4', code: 'PMO-02', name: 'PMO & Steering', color: '#B6309A', category: 'intern', sort: 0 },
  { id: 'p5', code: 'INT-12', name: 'Intern / Admin', color: '#7B3FB8', category: 'intern', sort: 1 },
  { id: 'p6', code: 'AKQ-05', name: 'Akquise / Angebot', color: '#19B3C6', category: 'akquise', sort: 0 },
];

const SEED_SEGMENTS: Segment[] = [
  { id: 's1', pid: 'p1', start: 8 * 60 + 5, end: 9 * 60 + 20, activity: 'Sprint Planning & Daily' },
  { id: 's2', pid: 'p3', start: 9 * 60 + 25, end: 10 * 60 + 10, activity: 'CRM Datenmodell Review' },
  { id: 's3', pid: 'p2', start: 10 * 60 + 35, end: 12 * 60, activity: 'Workshop-Vorbereitung Modul 2' },
  { id: 's4', pid: 'p1', start: 12 * 60 + 45, end: 14 * 60 + 32, activity: '' },
];

const STORAGE_KEY = 'rpc-zeiterfassung-v1';
/** Local-mode storage of the AI-Import inbox. */
const INBOX_STORAGE_KEY = 'rpc-zeiterfassung-inbox-v1';
/** Chosen Daily-Tasks display mode (categories vs. one priority list). */
const TASK_LIST_MODE_KEY = 'rpc-zeiterfassung-tasklist-mode-v1';

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Compact square icon button (reorder/delete in the maintenance view). */
function moveBtnStyle(color: string, bg: string, disabled: boolean): CSSProperties {
  return {
    flex: '0 0 auto',
    width: 26,
    height: 30,
    padding: 0,
    fontSize: 11,
    fontWeight: 700,
    border: 'none',
    background: bg,
    color,
    opacity: disabled ? 0.35 : 1,
    cursor: disabled ? 'default' : 'pointer',
  };
}

/** Stable reorder of a checklist: open items keep their order at the top, done
 *  items sink to the end (also keeping their relative order). */
/** Compact signature of the persisted data, used to avoid redundant cloud writes. */
function dataSignature(projects: Project[], segments: Segment[], todos: Todo[], initiatives: Initiative[], goalPrefs: GoalPref[]): string {
  return JSON.stringify({
    p: projects.map((p) => [p.id, p.code ?? '', p.name, p.color, p.category, p.sort, p.archived ?? false]),
    s: segments.map((s) => [s.id, s.pid, s.start, s.end, s.activity, s.plannedEnd ?? null, s.checklist ?? [], s.todoId ?? null]),
    t: todos.map((t) => [t.id, t.title, t.description ?? '', t.category, t.projectId, t.plannedMin, t.actualMin ?? null, t.completedAt ?? null, t.urgency, t.importance, t.drawing, t.photo ?? null, t.zug, t.archived, t.checklist ?? [], t.log ?? [], t.initiativeId ?? null, t.todayDay ?? null, t.todaySort ?? null, t.dueDate ?? null, t.dueAddedOn ?? null, t.goal ?? '', t.deliverable ?? '', t.customer ?? '', t.focusedAt ?? null]),
    i: initiatives.map((i) => [i.id, i.goalId, i.name, i.description, i.priority, i.sort, i.archived ?? false]),
    g: goalPrefs.map((g) => [g.goalId, g.priority]).sort((a, b) => (a[0] < b[0] ? -1 : 1)),
  });
}

function loadPersisted(): Pick<AppState, 'projects' | 'segments' | 'tileLayout' | 'todos' | 'initiatives' | 'goalPrefs'> | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!Array.isArray(data.projects)) return null;
    // older stored projects may predate the category/sort fields – default them
    const projects: Project[] = data.projects.map((p: Project, i: number) => ({
      ...p,
      category: isCategory(p.category) ? p.category : 'projekt',
      sort: typeof p.sort === 'number' ? p.sort : i,
    }));
    return {
      projects,
      segments: data.segments ?? [],
      tileLayout: data.tileLayout ?? 'grid',
      todos: data.todos ?? [],
      initiatives: (data.initiatives ?? []).map((i: Initiative) => ({ ...i, priority: safePriority(i.priority) })),
      goalPrefs: data.goalPrefs ?? [],
    };
  } catch {
    return null;
  }
}

function initialState(): AppState {
  const persisted = loadPersisted();
  const today = new Date();
  return {
    projects: persisted?.projects ?? SEED_PROJECTS,
    segments: persisted?.segments ?? SEED_SEGMENTS,
    todos: persisted?.todos ?? [],
    initiatives: persisted?.initiatives ?? [],
    goalPrefs: persisted?.goalPrefs ?? [],
    activeId: null,
    paused: false,
    pausedPid: null,
    tab: 'tasks',
    sheetSegId: null,
    tileLayout: persisted?.tileLayout ?? 'grid',
    fillGap: null,
    reportPeriod: 'woche',
    custFrom: isoDate(new Date(today.getFullYear(), today.getMonth(), 1)),
    custTo: isoDate(today),
  };
}

type Updater = Partial<AppState> | ((prev: AppState) => Partial<AppState>);

export default function App() {
  const [state, setStateRaw] = useState<AppState>(initialState);
  const [vNow, setVNow] = useState<number>(() => nowMinutes());

  // Cloud (Supabase) auth + sync state. In local mode these are pre-satisfied.
  const [authReady, setAuthReady] = useState(!isSupabaseConfigured);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  // True while the user arrived via a password-recovery link – then we show the
  // "set new password" screen instead of the app, even though a session exists.
  const [recovery, setRecovery] = useState(false);
  const [dataLoaded, setDataLoaded] = useState(!isSupabaseConfigured);
  const lastSyncRef = useRef('');
  // always-current snapshot + a stable handle to the latest cloud-reload fn, so
  // realtime/focus listeners (registered once) never act on stale closures.
  const stateRef = useRef<AppState | null>(null);
  const reloadRef = useRef<() => void>(() => {});

  // Daily-Tasks editor sheet: null = closed, 'new' = create, Todo = edit.
  const [todoSheet, setTodoSheet] = useState<Todo | 'new' | null>(null);
  // preselected Fristigkeit/Wichtigkeit for a new task (e.g. from a matrix field)
  const [newPreset, setNewPreset] = useState<{ urgency: number; importance: number } | null>(null);
  // AI-Import: tasks proposed by an AI (meinGPT via MCP or pasted JSON) that
  // wait for review. Kept outside AppState – synced row by row (table ai_inbox).
  const [inbox, setInbox] = useState<InboxItem[]>(() => {
    if (isSupabaseConfigured) return [];
    try {
      return JSON.parse(localStorage.getItem(INBOX_STORAGE_KEY) ?? '[]') as InboxItem[];
    } catch {
      return [];
    }
  });
  // pending confirmation dialog (e.g. before archiving a task / completing a booking)
  const [confirm, setConfirm] = useState<{ message: string; confirmLabel: string; onConfirm: () => void } | null>(null);

  const setState = (updater: Updater) =>
    setStateRaw((prev) => ({ ...prev, ...(typeof updater === 'function' ? updater(prev) : updater) }));

  // track the current Supabase session
  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) return;
    let active = true;
    supabase.auth.getSession().then(({ data }) => {
      if (!active) return;
      setUserEmail(data.session?.user?.email ?? null);
      setAuthReady(true);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') setRecovery(true);
      setUserEmail(session?.user?.email ?? null);
      setAuthReady(true);
      if (!session) {
        setDataLoaded(false);
        lastSyncRef.current = '';
      }
    });
    return () => {
      active = false;
      sub.subscription.unsubscribe();
    };
  }, []);

  // load this user's projects + today's bookings after sign-in
  useEffect(() => {
    if (!isSupabaseConfigured || !supabase || !userEmail || dataLoaded) return;
    let active = true;
    (async () => {
      try {
        const day = localISODate();
        let projects = await loadProjects();
        if (projects.length === 0) {
          await seedDefaultProjects(SEED_PROJECTS);
          projects = SEED_PROJECTS;
        }
        const segments = await loadSegments(day);
        // best-effort: the todos table may not exist yet (run schema.sql) – don't
        // let that block loading projects/bookings.
        let todos: Todo[] = [];
        try {
          todos = await loadTodos();
        } catch (e) {
          console.error('Supabase todos load failed (run schema.sql?)', e);
        }
        // best-effort as well: the initiatives/goal_prefs tables may not exist yet
        let initiatives: Initiative[] = [];
        try {
          initiatives = await loadInitiatives();
        } catch (e) {
          console.error('Supabase initiatives load failed (run schema.sql?)', e);
        }
        let goalPrefs: GoalPref[] = [];
        try {
          goalPrefs = await loadGoalPrefs();
        } catch (e) {
          console.error('Supabase goal_prefs load failed (run schema.sql?)', e);
        }
        if (!active) return;
        setStateRaw((prev) => ({
          ...prev,
          projects,
          segments,
          todos,
          initiatives,
          goalPrefs,
          activeId: null,
          paused: false,
          pausedPid: null,
          sheetSegId: null,
          fillGap: null,
        }));
        lastSyncRef.current = dataSignature(projects, segments, todos, initiatives, goalPrefs);
      } catch (e) {
        console.error('Supabase load failed', e);
      } finally {
        if (active) setDataLoaded(true);
      }
    })();
    return () => {
      active = false;
    };
  }, [userEmail, dataLoaded]);

  // write changes back to Supabase (debounced, skips no-op changes)
  useEffect(() => {
    if (!isSupabaseConfigured || !supabase || !userEmail || !dataLoaded) return;
    const signature = dataSignature(state.projects, state.segments, state.todos, state.initiatives, state.goalPrefs);
    if (signature === lastSyncRef.current) return;
    const t = setTimeout(async () => {
      try {
        await syncProjects(state.projects);
        try {
          await syncSegments(localISODate(), state.segments);
        } catch (e) {
          console.error('Supabase segments sync failed (run schema.sql?)', e);
        }
        try {
          await syncInitiatives(state.initiatives);
        } catch (e) {
          console.error('Supabase initiatives sync failed (run schema.sql?)', e);
        }
        try {
          await syncGoalPrefs(state.goalPrefs);
        } catch (e) {
          console.error('Supabase goal_prefs sync failed (run schema.sql?)', e);
        }
        try {
          await syncTodos(state.todos);
        } catch (e) {
          console.error('Supabase todos sync failed (run schema.sql?)', e);
        }
        lastSyncRef.current = signature;
      } catch (e) {
        console.error('Supabase sync failed', e);
      }
    }, 1200);
    return () => clearTimeout(t);
  }, [state.projects, state.segments, state.todos, state.initiatives, state.goalPrefs, userEmail, dataLoaded]);

  // ---------- live sync (pull) ----------
  // Re-read the cloud data and apply it – but only when there are no unsynced
  // local edits (otherwise we'd clobber what the user just typed). Aborts on any
  // load error so a hiccup never wipes local data.
  stateRef.current = state;
  async function reloadFromCloud() {
    if (!isSupabaseConfigured || !supabase || !userEmail || !dataLoaded) return;
    const cur = stateRef.current;
    if (!cur) return;
    // pending local edits → don't overwrite; the next event/focus reconciles
    if (dataSignature(cur.projects, cur.segments, cur.todos, cur.initiatives, cur.goalPrefs) !== lastSyncRef.current) return;
    try {
      const projects = await loadProjects();
      const segments = await loadSegments(localISODate());
      const todos = await loadTodos();
      // best-effort: keep the local lists while the tables are missing
      let initiatives = cur.initiatives;
      try {
        initiatives = await loadInitiatives();
      } catch {
        /* run schema.sql */
      }
      let goalPrefs = cur.goalPrefs;
      try {
        goalPrefs = await loadGoalPrefs();
      } catch {
        /* run schema.sql */
      }
      const remoteSig = dataSignature(projects, segments, todos, initiatives, goalPrefs);
      if (remoteSig === lastSyncRef.current) return; // nothing new
      setStateRaw((prev) => {
        // re-check the snapshot is still clean (no edit slipped in during the fetch)
        if (dataSignature(prev.projects, prev.segments, prev.todos, prev.initiatives, prev.goalPrefs) !== lastSyncRef.current) return prev;
        return { ...prev, projects, segments, todos, initiatives, goalPrefs };
      });
      lastSyncRef.current = remoteSig;
    } catch (e) {
      console.error('Cloud reload failed', e);
    }
  }
  reloadRef.current = reloadFromCloud;

  /** Fetch the AI-Import inbox (best effort: the table may not exist yet). */
  async function reloadInbox() {
    if (!isSupabaseConfigured || !supabase || !userEmail) return;
    try {
      setInbox(await loadInbox());
    } catch (e) {
      console.error('Supabase ai_inbox load failed (run schema.sql?)', e);
    }
  }
  const reloadInboxRef = useRef<() => void>(() => {});
  reloadInboxRef.current = reloadInbox;
  useEffect(() => {
    if (dataLoaded) reloadInboxRef.current();
  }, [dataLoaded, userEmail]);
  // local mode: keep the inbox in localStorage
  useEffect(() => {
    if (isSupabaseConfigured) return;
    try {
      localStorage.setItem(INBOX_STORAGE_KEY, JSON.stringify(inbox));
    } catch {
      /* ignore */
    }
  }, [inbox]);

  // Realtime: refresh as soon as any of this user's rows change on another device.
  useEffect(() => {
    if (!isSupabaseConfigured || !supabase || !userEmail || !dataLoaded) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { if (!cancelled) reloadRef.current(); }, 400);
    };
    let channel: ReturnType<NonNullable<typeof supabase>['channel']> | null = null;
    (async () => {
      const { data } = await supabase!.auth.getUser();
      const uid = data.user?.id;
      if (!uid || cancelled) return;
      channel = supabase!
        .channel('rt-sync')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'todos', filter: `user_id=eq.${uid}` }, schedule)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'projects', filter: `user_id=eq.${uid}` }, schedule)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'segments', filter: `user_id=eq.${uid}` }, schedule)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'initiatives', filter: `user_id=eq.${uid}` }, schedule)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'goal_prefs', filter: `user_id=eq.${uid}` }, schedule)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'ai_inbox', filter: `user_id=eq.${uid}` }, () => reloadInboxRef.current())
        .subscribe();
    })();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      if (channel && supabase) supabase.removeChannel(channel);
    };
  }, [userEmail, dataLoaded]);

  // Fallback: also refresh when the app regains focus / becomes visible.
  useEffect(() => {
    if (!isSupabaseConfigured) return;
    const onFocus = () => { reloadRef.current(); reloadInboxRef.current(); };
    const onVisible = () => { if (document.visibilityState === 'visible') { reloadRef.current(); reloadInboxRef.current(); } };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  async function logout() {
    if (supabase) await supabase.auth.signOut();
  }

  // live clock; extend the running booking to "now" each tick (FA-07)
  useEffect(() => {
    const tick = () => {
      const m = nowMinutes();
      setVNow(m);
      setStateRaw((prev) =>
        prev.activeId
          ? { ...prev, segments: prev.segments.map((g) => (g.id === prev.activeId ? { ...g, end: m } : g)) }
          : prev,
      );
    };
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, []);

  // persist projects, segments, todos and layout
  useEffect(() => {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          projects: state.projects,
          segments: state.segments,
          todos: state.todos,
          initiatives: state.initiatives,
          goalPrefs: state.goalPrefs,
          tileLayout: state.tileLayout,
        }),
      );
    } catch {
      /* ignore quota / privacy-mode errors */
    }
  }, [state.projects, state.segments, state.todos, state.initiatives, state.goalPrefs, state.tileLayout]);

  // Repair task categories once data is loaded: align each task with its project's
  // category and fold any invalid/empty category back to a known one, so no task
  // can stay invisible in the grouped lists.
  useEffect(() => {
    if (!dataLoaded) return;
    setStateRaw((prev) => {
      let changed = false;
      const todos = prev.todos.map((t) => {
        const p = t.projectId ? prev.projects.find((x) => x.id === t.projectId) : null;
        const next = p && isCategory(p.category) ? p.category : safeCategory(t.category);
        if (next !== t.category) {
          changed = true;
          return { ...t, category: next };
        }
        return t;
      });
      return changed ? { ...prev, todos } : prev;
    });
  }, [dataLoaded]);

  // Tasks with a due date: derive the urgency from the date and put tasks that
  // are due today or overdue on the Heute list – once per day, so removing one
  // from Heute by hand sticks until the next day. Re-runs when the day changes.
  const todayStr = localISODate();
  useEffect(() => {
    if (!dataLoaded) return;
    setStateRaw((prev) => {
      let changed = false;
      const day = todayStr;
      const sorts = prev.todos.filter((x) => x.todayDay === day && !x.archived).map((x) => x.todaySort ?? 0);
      let nextSort = sorts.length ? Math.max(...sorts) + 1 : 0;
      const todos = prev.todos.map((t) => {
        if (t.archived || !t.dueDate) return t;
        let n = t;
        const u = urgencyForDue(t.dueDate, day);
        if (u !== t.urgency) n = { ...n, urgency: u };
        if (daysUntil(t.dueDate, day) <= 0 && t.dueAddedOn !== day) {
          n = t.todayDay === day ? { ...n, dueAddedOn: day } : { ...n, todayDay: day, todaySort: nextSort++, dueAddedOn: day };
        }
        if (n !== t) changed = true;
        return n;
      });
      return changed ? { ...prev, todos } : prev;
    });
  }, [dataLoaded, todayStr, state.todos]);

  // ---------- actions ----------
  /** Add a new (empty-named) project to a category section, ready to be typed in. */
  function addProject(category: TodoCategory) {
    setState((s) => {
      const id = 'p' + Date.now();
      // colour is no longer shown in the UI; assign one automatically so the
      // (still required) field stays populated.
      const color = PALETTE[s.projects.length % PALETTE.length];
      const inCat = s.projects.filter((p) => p.category === category && !p.archived);
      const sort = inCat.length ? Math.max(...inCat.map((p) => p.sort)) + 1 : 0;
      return { projects: s.projects.concat([{ id, code: '', name: '', color, category, sort, archived: false }]) };
    });
  }

  function updateProjectName(pid: string, v: string) {
    setState((s) => ({ projects: s.projects.map((p) => (p.id === pid ? { ...p, name: v } : p)) }));
  }

  /** Move a project up/down within its category (normalises sort on each move). */
  function moveProject(pid: string, dir: -1 | 1) {
    setState((s) => {
      const p = s.projects.find((x) => x.id === pid);
      if (!p) return s;
      const ordered = s.projects.filter((x) => x.category === p.category && !x.archived).sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name, 'de'));
      const idx = ordered.findIndex((x) => x.id === pid);
      const j = idx + dir;
      if (j < 0 || j >= ordered.length) return s;
      [ordered[idx], ordered[j]] = [ordered[j], ordered[idx]];
      const sortById = new Map(ordered.map((x, i) => [x.id, i]));
      return { projects: s.projects.map((x) => (sortById.has(x.id) ? { ...x, sort: sortById.get(x.id)! } : x)) };
    });
  }

  /** Soft-delete a project: hide it from maintenance & assignment, but keep it so
   *  the Reporting can still show historical tasks of that project. */
  function deleteProject(pid: string) {
    setState((s) => {
      const cur = s.activeId ? s.segments.find((g) => g.id === s.activeId) : null;
      const clearActive = !!cur && cur.pid === pid;
      return {
        projects: s.projects.map((p) => (p.id === pid ? { ...p, archived: true } : p)),
        activeId: clearActive ? null : s.activeId,
        paused: s.pausedPid === pid ? false : s.paused,
        pausedPid: s.pausedPid === pid ? null : s.pausedPid,
      };
    });
  }

  // ---------- daily tasks ----------
  function saveTodo(todo: Todo) {
    setState((s) => {
      const exists = s.todos.some((t) => t.id === todo.id);
      return {
        todos: exists ? s.todos.map((t) => (t.id === todo.id ? todo : t)) : s.todos.concat([todo]),
      };
    });
    setTodoSheet(null);
  }
  function deleteTodo(id: string) {
    setState((s) => ({ todos: s.todos.filter((t) => t.id !== id) }));
    setTodoSheet(null);
  }
  /** Append a confirmed log entry to an already-saved task (newest first). */
  function addTodoLog(id: string, entry: TodoLogEntry) {
    setState((s) => ({ todos: s.todos.map((t) => (t.id === id ? { ...t, log: [entry, ...(t.log ?? [])] } : t)) }));
  }
  /** Remove one log entry (matched by timestamp + text) from a saved task. */
  function deleteTodoLog(id: string, entry: TodoLogEntry) {
    setState((s) => ({
      todos: s.todos.map((t) => {
        if (t.id !== id) return t;
        const log = (t.log ?? []).slice();
        const i = log.findIndex((e) => e.at === entry.at && e.text === entry.text);
        if (i >= 0) log.splice(i, 1);
        return { ...t, log };
      }),
    }));
  }
  /** "Erledigt" from the ToDo list (without timing): move the task to the archive. */
  function archiveTodo(id: string) {
    setState((s) => ({ todos: s.todos.map((t) => (t.id === id ? { ...t, archived: true, completedAt: localISODate(), todayDay: null, todaySort: null, focusedAt: null } : t)) }));
  }

  // ---------- AI-Import ----------
  /** Add proposed tasks (e.g. from pasted JSON) to the inbox. */
  function addToInbox(items: InboxItem[]) {
    setInbox((cur) => cur.concat(items));
    insertInbox(items).catch((e) => console.error('Supabase ai_inbox insert failed (run schema.sql?)', e));
  }
  /** Drop items from the inbox (after "Übernehmen" or "Ablehnen"). */
  function removeFromInbox(ids: string[]) {
    const set = new Set(ids);
    setInbox((cur) => cur.filter((i) => !set.has(i.id)));
    deleteInbox(ids).catch((e) => console.error('Supabase ai_inbox delete failed', e));
  }
  /** "Übernehmen": create the reviewed tasks and remove them from the inbox. */
  function takeFromInbox(entries: { inboxId: string; todo: Todo }[], markToday: boolean) {
    const day = localISODate();
    setState((st) => {
      const sorts = st.todos.filter((x) => x.todayDay === day && !x.archived).map((x) => x.todaySort ?? 0);
      let next = sorts.length ? Math.max(...sorts) + 1 : 0;
      const added = entries.map((e) => (markToday ? { ...e.todo, todayDay: day, todaySort: next++ } : e.todo));
      return { todos: st.todos.concat(added) };
    });
    removeFromInbox(entries.map((e) => e.inboxId));
  }

  // ---------- heute ----------
  /** Mark / unmark a task for today; newly marked tasks go to the end of the
   *  Heute list. Markers of past days count as unmarked (list empties at midnight). */
  // ---------- fokus ----------
  /** The open task currently in focus (latest focusedAt wins, should be one). */
  const focusTodo =
    state.todos
      .filter((t) => !t.archived && t.focusedAt)
      .sort((a, b) => ((a.focusedAt ?? '') < (b.focusedAt ?? '') ? 1 : -1))[0] ?? null;
  /** Put a task in focus (only one at a time) and open the Fokus tab; asks
   *  first when another task is in focus. */
  function requestFocus(id: string) {
    const doIt = () => {
      const at = new Date().toISOString();
      setState((s) => ({
        tab: 'fokus',
        todos: s.todos.map((t) => (t.id === id ? { ...t, focusedAt: at } : t.focusedAt ? { ...t, focusedAt: null } : t)),
      }));
    };
    if (focusTodo && focusTodo.id !== id) {
      const t = state.todos.find((x) => x.id === id);
      setConfirm({
        message: `„${focusTodo.title}“ ist gerade im Fokus. Pausieren und stattdessen „${t?.title ?? ''}“ fokussieren?`,
        confirmLabel: 'Fokussieren',
        onConfirm: doIt,
      });
    } else doIt();
  }
  /** "Pausieren": take the task out of focus (its focus fields stay). */
  function pauseFocus(id: string) {
    setState((s) => ({ todos: s.todos.map((t) => (t.id === id ? { ...t, focusedAt: null } : t)) }));
  }
  /** Change fields of a task in place (used by the Fokus view, saved automatically). */
  function patchTodo(id: string, patch: Partial<Todo>) {
    setState((s) => ({ todos: s.todos.map((t) => (t.id === id ? { ...t, ...patch } : t)) }));
  }

  function toggleToday(id: string) {
    const day = localISODate();
    setState((s) => {
      const t = s.todos.find((x) => x.id === id);
      if (!t) return {};
      if (t.todayDay === day) {
        return { todos: s.todos.map((x) => (x.id === id ? { ...x, todayDay: null, todaySort: null } : x)) };
      }
      const sorts = s.todos.filter((x) => x.todayDay === day && !x.archived).map((x) => x.todaySort ?? 0);
      const next = sorts.length ? Math.max(...sorts) + 1 : 0;
      return { todos: s.todos.map((x) => (x.id === id ? { ...x, todayDay: day, todaySort: next } : x)) };
    });
  }
  /** Store the new Heute order after a drag & drop (ids in display order). */
  function reorderToday(ids: string[]) {
    setState((s) => ({
      todos: s.todos.map((x) => {
        const k = ids.indexOf(x.id);
        return k < 0 ? x : { ...x, todaySort: k };
      }),
    }));
  }

  // ---------- derived ----------
  const s = state;
  const isReport = s.tab === 'report';
  const isTasks = s.tab === 'tasks';
  const isHeute = s.tab === 'heute';
  const isMatrix = s.tab === 'matrix';
  const isAiImport = s.tab === 'aiimport';
  const isFokus = s.tab === 'fokus';
  const isAdmin = s.tab === 'admin';
  const today = new Date();
  const dateText = today.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'long' });
  const clockText = fmtClock(vNow);

  /** "Erledigt" from a task list: confirm, then archive. */
  function requestComplete(id: string) {
    const t = state.todos.find((x) => x.id === id);
    setConfirm({
      message: `Aufgabe${t?.title ? ` „${t.title}“` : ''} ins Archiv verschieben?`,
      confirmLabel: 'Erledigt',
      onConfirm: () => archiveTodo(id),
    });
  }

  // ---------- render ----------
  if (isSupabaseConfigured && !authReady) return <LoadingScreen text="Lädt …" />;
  if (isSupabaseConfigured && recovery) return <SetPassword onDone={() => setRecovery(false)} />;
  if (isSupabaseConfigured && !userEmail) return <Login />;
  if (isSupabaseConfigured && !dataLoaded) return <LoadingScreen text="Daten werden geladen …" />;

  return (
    <div
      className="tk-vh"
      style={{
        display: 'flex',
        justifyContent: 'center',
        background: '#DDE3E7',
        fontFamily: "'Roboto Condensed','Roboto',system-ui,sans-serif",
        overflow: 'hidden',
      }}
    >
      <div
        className="tk-vh"
        style={{
          width: '100%',
          maxWidth: 430,
          background: C.lt1,
          position: 'relative',
          display: 'flex',
          flexDirection: 'column',
          minHeight: 0,
          boxShadow: '0 0 40px rgba(14,23,33,.14)',
          overflow: 'hidden',
        }}
      >
        {/* Header */}
        <header
          style={{
            flex: '0 0 auto',
            padding: '18px 20px 14px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            background: C.lt1,
            borderBottom: '1px solid #EAEDEF',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 9 }}>
            <span style={{ fontWeight: 700, fontSize: 22, letterSpacing: '-.5px', color: C.accent1 }}>rpc</span>
            <span
              style={{
                fontSize: 11,
                letterSpacing: '.14em',
                textTransform: 'uppercase',
                color: C.greyFooter,
                fontWeight: 500,
              }}
            >
              Task Management
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div style={{ textAlign: 'right', lineHeight: 1.2, whiteSpace: 'nowrap' }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: C.dk1, whiteSpace: 'nowrap' }}>{dateText}</div>
              <div style={{ fontSize: 11, color: C.greyFooter, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                {clockText} Uhr
              </div>
            </div>
          </div>
        </header>

        {/* Body */}
        <main className="tk-scroll" style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', background: C.lt1 }}>
          {isReport && (
            <ReportView
              state={s}
              period={s.reportPeriod}
              onSetPeriod={(p) => setState({ reportPeriod: p })}
              today={today}
              onEdit={(t) => setTodoSheet(t)}
            />
          )}

          {isAiImport && (
            <AIImportView
              projects={s.projects}
              todos={s.todos}
              inbox={inbox}
              onAdd={addToInbox}
              onTake={takeFromInbox}
              onReject={(id) => removeFromInbox([id])}
            />
          )}

          {isHeute && (
            <TodayView
              state={s}
              onEdit={(t) => setTodoSheet(t)}
              onToggleToday={toggleToday}
              onReorder={reorderToday}
              onComplete={requestComplete}
              focusId={focusTodo?.id ?? null}
              onFocus={requestFocus}
            />
          )}

          {isFokus && (
            <FokusView
              state={s}
              todo={focusTodo}
              onPatch={patchTodo}
              onAddLog={addTodoLog}
              onPause={pauseFocus}
              onComplete={requestComplete}
              onEdit={(t) => setTodoSheet(t)}
              onFocus={requestFocus}
            />
          )}

          {isMatrix && (
            <MatrixView
              state={s}
              onAdd={(preset) => {
                setNewPreset(preset);
                setTodoSheet('new');
              }}
              onEdit={(t) => setTodoSheet(t)}
              onToggleToday={toggleToday}
              onComplete={requestComplete}
            />
          )}

          {isTasks && (
            <DailyTasksView
              state={s}
              onAdd={() => {
                setNewPreset(null);
                setTodoSheet('new');
              }}
              onEdit={(t) => setTodoSheet(t)}
              onToggleToday={toggleToday}
              onComplete={requestComplete}
            />
          )}

          {isAdmin && (
            <AdminView
              state={s}
              onUpdateName={updateProjectName}
              onMoveProject={moveProject}
              onDeleteProject={deleteProject}
              onAddProject={addProject}
              accountEmail={isSupabaseConfigured ? userEmail : null}
              onLogout={logout}
            />
          )}
        </main>

        {/* Bottom nav */}
        <BottomNav tab={s.tab} onSelect={(t) => setState({ tab: t })} focusActive={!!focusTodo} inboxCount={inbox.filter((i) => candidateFromRaw(i.payload, IMPORT_LABELS)).length} />

        {/* Daily-Task editor */}
        {todoSheet && (
          <TodoSheet
            key={todoSheet === 'new' ? 'new' : todoSheet.id}
            initial={todoSheet === 'new' ? null : todoSheet}
            preset={todoSheet === 'new' ? newPreset : null}
            projects={s.projects}
            onSave={saveTodo}
            onDelete={todoSheet === 'new' ? undefined : () => deleteTodo(todoSheet.id)}
            onAddLog={addTodoLog}
            onDeleteLog={deleteTodoLog}
            onFocus={(t) => {
              saveTodo(t);
              requestFocus(t.id);
            }}
            isFocused={todoSheet !== 'new' && focusTodo?.id === todoSheet.id}
            onClose={() => setTodoSheet(null)}
          />
        )}

        {/* Confirmation dialog (archive task / complete booking) */}
        {confirm && (
          <ConfirmDialog
            message={confirm.message}
            confirmLabel={confirm.confirmLabel}
            onConfirm={() => {
              confirm.onConfirm();
              setConfirm(null);
            }}
            onCancel={() => setConfirm(null)}
          />
        )}
      </div>
    </div>
  );
}

/* ======================= CONFIRM DIALOG ======================= */
function ConfirmDialog(props: { message: string; confirmLabel: string; onConfirm: () => void; onCancel: () => void }) {
  const { message, confirmLabel, onConfirm, onCancel } = props;
  return (
    <div
      onClick={onCancel}
      style={{ position: 'absolute', inset: 0, background: 'rgba(14,23,33,.45)', zIndex: 40, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, animation: 'tkFade .18s ease' }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ width: '100%', maxWidth: 340, background: C.lt1, padding: '20px 20px 18px', boxShadow: '0 10px 40px rgba(14,23,33,.28)' }}
      >
        <div style={{ fontSize: 15, fontWeight: 700, color: C.dk1, lineHeight: 1.4 }}>{message}</div>
        <div style={{ display: 'flex', gap: 10, marginTop: 18 }}>
          <button type="button" onClick={onCancel} style={{ flex: 1, padding: 12, background: C.lt2, color: C.dk1, fontSize: 14, fontWeight: 700 }}>
            Abbrechen
          </button>
          <button type="button" onClick={onConfirm} style={{ flex: 1, padding: 12, background: '#2E8B3D', color: C.lt1, fontSize: 14, fontWeight: 700 }}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ======================= REPORTING ======================= */
type ReportSort = 'importance' | 'duration' | 'date';
type CatFilter = 'all' | TodoCategory;
const NO_PROJECT = '__none__';

function ReportView(props: {
  state: AppState;
  period: ReportPeriod;
  onSetPeriod: (p: ReportPeriod) => void;
  today: Date;
  onEdit: (t: Todo) => void;
}) {
  const { state: s, period, onSetPeriod, today, onEdit } = props;
  const [catFilter, setCatFilter] = useState<CatFilter>('all');
  const [projFilter, setProjFilter] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<ReportSort>('date');

  const { from, to } = periodRange(period, s.custFrom, s.custTo, today);
  // completed tasks in the slice (legacy ones without a date are listed in Archiv)
  const done = s.todos.filter((t) => t.archived && t.completedAt && t.completedAt >= from && t.completedAt <= to);

  // resolve project names incl. soft-deleted ("archived") ones, so history stays visible
  const projById = new Map(s.projects.map((p) => [p.id, p] as const));
  const projName = (id: string | null) => (id ? projById.get(id)?.name : null) || '(kein Projekt)';

  // tasks of the chosen category (or all)
  const catTasks = catFilter === 'all' ? done : done.filter((t) => safeCategory(t.category) === catFilter);

  // project breakdown within the selected category
  const pmap = new Map<string, number>();
  for (const t of catTasks) {
    const k = t.projectId ?? NO_PROJECT;
    pmap.set(k, (pmap.get(k) ?? 0) + 1);
  }
  const projGroups = [...pmap.entries()].map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count);
  const maxCount = Math.max(1, ...projGroups.map((g) => g.count));
  const activeProj = projFilter && pmap.has(projFilter) ? projFilter : null;

  // the task list shown below (category + optional project filter)
  const shown = activeProj ? catTasks.filter((t) => (t.projectId ?? NO_PROJECT) === activeProj) : catTasks;
  const dur = (t: Todo) => t.actualMin ?? t.plannedMin;
  const list = shown.slice().sort((a, b) => {
    if (sortKey === 'importance') return a.importance - b.importance || dur(b) - dur(a);
    if (sortKey === 'duration') return dur(b) - dur(a);
    return a.completedAt! < b.completedAt! ? 1 : a.completedAt! > b.completedAt! ? -1 : 0;
  });

  const totalMin = shown.reduce((a, t) => a + (t.actualMin ?? 0), 0);
  const timedCount = shown.filter((t) => t.actualMin != null).length;
  const avgMin = timedCount > 0 ? Math.round(totalMin / timedCount) : 0;

  const segBar = <T extends string>(opts: [T, string][], val: T, set: (v: T) => void) => (
    <div style={{ display: 'flex', border: '1px solid #D5DBDF', background: C.lt2, overflow: 'hidden' }}>
      {opts.map(([k, lbl]) => (
        <button key={k} type="button" onClick={() => set(k)} style={{ flex: '1 1 auto', padding: '8px 3px', fontSize: 12, fontWeight: 700, textAlign: 'center', color: val === k ? C.lt1 : '#5E7184', background: val === k ? C.accent1 : 'transparent' }}>
          {lbl}
        </button>
      ))}
    </div>
  );
  const sectionLabel = (txt: string) => (
    <div style={{ fontSize: 11, letterSpacing: '.12em', textTransform: 'uppercase', color: C.greyFooter, fontWeight: 700, margin: '26px 0 10px' }}>{txt}</div>
  );

  return (
    <section style={{ padding: '18px 20px 36px' }}>
      <div style={{ marginBottom: 16 }}>{segBar<ReportPeriod>([['woche', 'Woche'], ['monat', 'Monat'], ['jahr', 'Jahr']], period, onSetPeriod)}</div>

      {done.length === 0 ? (
        <div style={{ fontSize: 13, color: C.muted, padding: '8px 0' }}>Keine erledigten Aufgaben in diesem Zeitraum.</div>
      ) : (
        <>
          {/* ---- Kopfzahl: Anzahl im Fokus (folgt dem Filter) ---- */}
          <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 14 }}>
            <div>
              <div style={{ fontSize: 40, fontWeight: 300, color: C.accent1, fontVariantNumeric: 'tabular-nums', lineHeight: 1 }}>{shown.length}</div>
              <div style={{ fontSize: 11, letterSpacing: '.08em', textTransform: 'uppercase', color: C.greyFooter, marginTop: 4 }}>erledigte Aufgaben</div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: 14, fontWeight: 700, color: C.dk1, fontVariantNumeric: 'tabular-nums' }}>{fmtDur(totalMin)} Std</div>
              <div style={{ fontSize: 11, color: C.muted, fontVariantNumeric: 'tabular-nums' }}>Ø {fmtDur(avgMin)} / Aufgabe</div>
            </div>
          </div>

          {/* ---- Verteilung: feste Kategorie-Filter ---- */}
          {sectionLabel('Verteilung')}
          {segBar<CatFilter>([['all', 'Alle'], ['projekt', 'Projekt'], ['akquise', 'Akquise'], ['intern', 'Intern']], catFilter, (c) => { setCatFilter(c); setProjFilter(null); })}

          {(
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 12 }}>
              {projGroups.length === 0 ? (
                <div style={{ fontSize: 13, color: C.muted, padding: '2px 0' }}>Keine Aufgaben in diesem Filter.</div>
              ) : (
                projGroups.map((g) => {
                  const on = activeProj === g.key;
                  const p = g.key === NO_PROJECT ? null : projById.get(g.key);
                  return (
                    <button
                      key={g.key}
                      type="button"
                      onClick={() => setProjFilter(on ? null : g.key)}
                      style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', border: '1px solid ' + (on ? C.accent1 : '#E1E5E8'), background: on ? C.lt2 : C.lt1, textAlign: 'left' }}
                    >
                      <span style={{ width: 10, height: 10, flex: '0 0 auto', background: p?.color ?? '#9AA7B0', borderRadius: 2 }} />
                      <span style={{ fontSize: 13, fontWeight: 700, color: C.dk1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {projName(g.key === NO_PROJECT ? null : g.key)}
                        {p?.archived && <span style={{ color: C.muted, fontWeight: 500 }}> (entfernt)</span>}
                      </span>
                      <span style={{ marginLeft: 'auto', flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ width: 64, height: 6, background: '#F0F2F3', position: 'relative', display: 'inline-block' }}>
                          <span style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: Math.round((g.count / maxCount) * 100) + '%', background: p?.color ?? '#9AA7B0' }} />
                        </span>
                        <span style={{ fontSize: 15, fontWeight: 700, color: C.dk1, fontVariantNumeric: 'tabular-nums', width: 26, textAlign: 'right' }}>{g.count}</span>
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          )}

          {/* ---- Aufgaben (Drill-down, sortierbar) ---- */}
          {sectionLabel(activeProj ? `Aufgaben · ${projName(activeProj === NO_PROJECT ? null : activeProj)}` : 'Aufgaben')}
          {segBar<ReportSort>([['importance', 'Wichtigkeit'], ['duration', 'Dauer'], ['date', 'Datum']], sortKey, setSortKey)}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 12 }}>
            {list.map((t) => (
              <div
                key={t.id}
                onClick={() => onEdit(t)}
                style={{ border: '1px solid #E1E5E8', background: C.lt1, padding: '9px 11px', cursor: 'pointer' }}
              >
                <div style={{ fontSize: 14, fontWeight: 700, color: C.dk1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {t.title.trim() === '' ? '(ohne Titel)' : t.title}
                </div>
                <div style={{ fontSize: 11, color: C.muted, marginTop: 3, display: 'flex', flexWrap: 'wrap', gap: 8, fontVariantNumeric: 'tabular-nums' }}>
                  <span>{projName(t.projectId)}{t.projectId && projById.get(t.projectId)?.archived ? ' (entfernt)' : ''}</span>
                  <span>· Wichtigkeit {t.importance + 1}</span>
                  <span>· Plan {fmtDur(t.plannedMin)}{t.actualMin != null ? ` · Ist ${fmtDur(t.actualMin)}` : ''}</span>
                  {t.completedAt && <span>· {fmtDayShort(t.completedAt)}</span>}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

/* ======================= PFLEGE ======================= */
function AdminView(props: {
  state: AppState;
  onUpdateName: (pid: string, v: string) => void;
  onMoveProject: (pid: string, dir: -1 | 1) => void;
  onDeleteProject: (pid: string) => void;
  onAddProject: (category: TodoCategory) => void;
  accountEmail: string | null;
  onLogout: () => void;
}) {
  const { state: s, onUpdateName, onMoveProject, onDeleteProject, onAddProject, accountEmail, onLogout } = props;

  const section = (cat: TodoCategory) => {
    const rows = s.projects.filter((p) => p.category === cat && !p.archived).sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name, 'de'));
    return (
      <div key={cat} style={{ marginBottom: 22 }}>
        <div style={{ fontSize: 11, letterSpacing: '.12em', textTransform: 'uppercase', color: C.accent1, fontWeight: 700, marginBottom: 8 }}>
          {CATEGORY_LABELS[cat]} <span style={{ color: C.muted }}>({rows.length})</span>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {rows.map((p, i, arr) => (
            <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <input
                value={p.name}
                onChange={(e) => onUpdateName(p.id, e.target.value)}
                placeholder="Projektname …"
                style={{ flex: '1 1 auto', minWidth: 0, border: '1px solid #D5DBDF', padding: '8px 10px', fontSize: 14, color: C.dk1, background: C.lt2, outline: 'none' }}
              />
              <button type="button" onClick={() => onMoveProject(p.id, -1)} disabled={i === 0} style={moveBtnStyle(C.dk1, C.lt2, i === 0)}>
                ▲
              </button>
              <button type="button" onClick={() => onMoveProject(p.id, 1)} disabled={i === arr.length - 1} style={moveBtnStyle(C.dk1, C.lt2, i === arr.length - 1)}>
                ▼
              </button>
              <button type="button" onClick={() => onDeleteProject(p.id)} title="Projekt löschen" style={moveBtnStyle(C.critical, C.lt2, false)}>
                ✕
              </button>
            </div>
          ))}
        </div>
        <button
          type="button"
          onClick={() => onAddProject(cat)}
          style={{ marginTop: 8, padding: '7px 12px', background: C.lt2, color: C.dk1, fontSize: 12, fontWeight: 700 }}
        >
          + Projekt
        </button>
      </div>
    );
  };

  return (
    <section style={{ padding: '18px 20px 36px' }}>
      <div style={{ fontSize: 11, letterSpacing: '.14em', textTransform: 'uppercase', color: C.greyFooter, fontWeight: 700, marginBottom: 4 }}>
        Projekte verwalten
      </div>
      <p style={{ fontSize: 12, lineHeight: 1.5, color: C.greyFooter, margin: '0 0 18px' }}>
        Projekte je Bereich anlegen, umbenennen, sortieren oder löschen.
      </p>

      {(['projekt', 'akquise', 'intern'] as TodoCategory[]).map((c) => section(c))}

      {accountEmail && <MeinGptSection />}

      {accountEmail && (
        <div style={{ marginTop: 26, borderTop: '1px solid #EAEDEF', paddingTop: 16, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 10, letterSpacing: '.1em', textTransform: 'uppercase', color: C.greyFooter, fontWeight: 700 }}>Angemeldet als</div>
            <div style={{ fontSize: 13, color: C.dk1, fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{accountEmail}</div>
          </div>
          <button
            type="button"
            onClick={onLogout}
            style={{ flex: '0 0 auto', padding: '9px 14px', border: '1px solid #D5DBDF', background: C.lt1, color: C.accent1, fontSize: 12, fontWeight: 700, letterSpacing: '.06em', textTransform: 'uppercase' }}
          >
            Abmelden
          </button>
        </div>
      )}
    </section>
  );
}

/* ======================= MEINGPT-VERBINDUNG ======================= */
/** Admin section: personal keys for the meinGPT MCP server. A new key is shown
 *  exactly once; the database keeps only its hash. Deleting a key ("Sperren")
 *  cuts meinGPT off immediately. */
function MeinGptSection() {
  const [tokens, setTokens] = useState<ApiToken[] | null>(null);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<'key' | 'url' | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const serverUrl = `${supabaseUrl.replace(/\/+$/, '')}/functions/v1/taskplanner-mcp`;

  async function refresh() {
    try {
      setTokens(await loadTokens());
      setError(null);
    } catch {
      setTokens([]);
      setError('Schlüssel konnten nicht geladen werden (SQL-Skript ausgeführt?).');
    }
  }
  useEffect(() => {
    refresh();
  }, []);

  async function generate() {
    setBusy(true);
    try {
      setNewKey(await createToken('meinGPT'));
      setError(null);
      await refresh();
    } catch {
      setError('Schlüssel konnte nicht erzeugt werden (SQL-Skript ausgeführt?).');
    } finally {
      setBusy(false);
    }
  }
  async function revoke(id: string) {
    setConfirmId(null);
    try {
      await deleteToken(id);
      await refresh();
    } catch {
      setError('Schlüssel konnte nicht gesperrt werden.');
    }
  }
  async function copy(text: string, what: 'key' | 'url') {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
    } catch {
      setCopied(null);
    }
  }
  const fmt = (iso: string) => new Date(iso).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const mono: CSSProperties = { display: 'block', fontFamily: 'ui-monospace, monospace', fontSize: 12, background: C.lt1, border: '1px solid #E1E5E8', padding: '6px 8px', wordBreak: 'break-all', userSelect: 'all', WebkitUserSelect: 'all' };

  return (
    <div style={{ marginTop: 26, borderTop: '1px solid #EAEDEF', paddingTop: 16 }}>
      <div style={{ fontSize: 11, letterSpacing: '.14em', textTransform: 'uppercase', color: C.greyFooter, fontWeight: 700, marginBottom: 4 }}>Verbindung zu meinGPT</div>
      <p style={{ fontSize: 12, lineHeight: 1.5, color: C.greyFooter, margin: '0 0 10px' }}>
        Erzeuge einen Schlüssel und trage ihn zusammen mit der Server-Adresse in meinGPT ein. meinGPT kann dann deine Aufgaben lesen und neue vorschlagen (sie landen im Reiter „AI-Import“). Der Schlüssel wird nur einmal angezeigt.
      </p>

      <div style={{ fontSize: 12, fontWeight: 700, color: C.dk1, marginBottom: 4 }}>Server-Adresse</div>
      <code style={mono}>{serverUrl}</code>
      <button type="button" onClick={() => copy(serverUrl, 'url')} style={{ marginTop: 6, padding: '6px 10px', background: C.lt2, color: C.accent1, fontSize: 12, fontWeight: 700 }}>
        {copied === 'url' ? '✓ Kopiert' : '⧉ Adresse kopieren'}
      </button>

      <div style={{ marginTop: 14 }}>
        <button type="button" onClick={generate} disabled={busy} style={{ padding: '9px 14px', background: busy ? '#C7CFD4' : C.accent1, color: C.lt1, fontSize: 12, fontWeight: 700 }}>
          {busy ? 'Erzeuge …' : '+ Neuen Schlüssel erzeugen'}
        </button>
      </div>
      {newKey && (
        <div style={{ marginTop: 10, background: '#FFF8E6', border: '1px solid #E8B81E', padding: 10 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: C.dk1, marginBottom: 6 }}>Neuer Schlüssel – jetzt kopieren, er wird nicht wieder angezeigt:</div>
          <code style={mono}>{newKey}</code>
          <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
            <button type="button" onClick={() => copy(newKey, 'key')} style={{ padding: '6px 10px', background: C.lt1, border: '1px solid ' + C.accent1, color: C.accent1, fontSize: 12, fontWeight: 700 }}>
              {copied === 'key' ? '✓ Kopiert' : '⧉ Schlüssel kopieren'}
            </button>
            <button type="button" onClick={() => { setNewKey(null); setCopied(null); }} style={{ padding: '6px 10px', background: 'transparent', color: C.greyFooter, fontSize: 12, fontWeight: 700 }}>
              Ausblenden
            </button>
          </div>
        </div>
      )}
      {error && <div style={{ fontSize: 12, color: C.critical, fontWeight: 700, marginTop: 8 }}>{error}</div>}

      <div style={{ fontSize: 10, letterSpacing: '.1em', textTransform: 'uppercase', color: C.greyFooter, fontWeight: 700, margin: '14px 0 4px' }}>Aktive Schlüssel</div>
      {tokens === null ? (
        <div style={{ fontSize: 12, color: C.muted }}>Lädt …</div>
      ) : tokens.length === 0 ? (
        <div style={{ fontSize: 12, color: C.muted }}>Keine aktiven Schlüssel.</div>
      ) : (
        tokens.map((t) => (
          <div key={t.id} style={{ padding: '8px 0', borderBottom: '1px solid #EAEDEF' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: C.dk1 }}>{t.name} <span style={{ fontWeight: 500, color: C.muted, fontFamily: 'ui-monospace, monospace', fontSize: 11 }}>{t.hint}…</span></div>
                <div style={{ fontSize: 11, color: C.muted }}>erstellt {fmt(t.createdAt)} · zuletzt genutzt {t.lastUsedAt ? fmt(t.lastUsedAt) : 'noch nie'}</div>
              </div>
              <button type="button" onClick={() => setConfirmId(t.id)} style={{ flex: '0 0 auto', padding: '6px 10px', border: '1px solid ' + C.critical, background: C.lt1, color: C.critical, fontSize: 12, fontWeight: 700 }}>
                Sperren
              </button>
            </div>
            {confirmId === t.id && (
              <div style={{ marginTop: 8, padding: '10px 11px', background: '#FBE9F0', border: '1px solid ' + C.critical }}>
                <div style={{ fontSize: 13, color: C.dk1, marginBottom: 8 }}>Schlüssel sperren? meinGPT hat damit sofort keinen Zugriff mehr.</div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" onClick={() => setConfirmId(null)} style={{ flex: 1, padding: 9, background: C.lt2, color: C.dk1, fontSize: 13, fontWeight: 700 }}>Abbrechen</button>
                  <button type="button" onClick={() => revoke(t.id)} style={{ flex: 1, padding: 9, background: C.critical, color: C.lt1, fontSize: 13, fontWeight: 700 }}>Sperren</button>
                </div>
              </div>
            )}
          </div>
        ))
      )}
    </div>
  );
}

/* ======================= LOADING ======================= */
function LoadingScreen({ text }: { text: string }) {
  return (
    <div
      style={{
        height: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: '#DDE3E7',
        fontFamily: "'Roboto Condensed','Roboto',system-ui,sans-serif",
      }}
    >
      <div style={{ fontSize: 13, letterSpacing: '.14em', textTransform: 'uppercase', color: C.greyFooter, fontWeight: 700 }}>{text}</div>
    </div>
  );
}

/* ======================= BOTTOM NAV ======================= */
function BottomNav({ tab, onSelect, focusActive, inboxCount }: { tab: Tab; onSelect: (t: Tab) => void; focusActive: boolean; inboxCount: number }) {
  const wrench = (
    <svg width={19} height={19} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" style={{ display: 'block' }}>
      <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
    </svg>
  );
  const checklist = (
    <svg width={19} height={19} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" style={{ display: 'block' }}>
      <path d="M9 6h11M9 12h11M9 18h11M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2" />
    </svg>
  );
  const sparkle = (
    <svg width={19} height={19} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" style={{ display: 'block' }}>
      <path d="M12 3l1.9 5.6L19.5 10.5l-5.6 1.9L12 18l-1.9-5.6L4.5 10.5l5.6-1.9z" />
      <path d="M19 3v4M17 5h4M5 17v4M3 19h4" />
    </svg>
  );
  const gridIcon = (
    <svg width={19} height={19} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" style={{ display: 'block' }}>
      <rect x="3" y="3" width="7" height="7" />
      <rect x="14" y="3" width="7" height="7" />
      <rect x="3" y="14" width="7" height="7" />
      <rect x="14" y="14" width="7" height="7" />
    </svg>
  );
  // [tab, label ('' = icon only), icon, accent colour (null = default blue)]
  const items: [Tab, string, React.ReactNode, string | null][] = [
    ['aiimport', 'AI-Import', sparkle, null],
    ['tasks', 'Tasks', checklist, null],
    ['matrix', 'Matrix', gridIcon, null],
    ['heute', 'Heute', SunIcon({ size: 19 }), null],
    ['fokus', 'Fokus', FocusIcon({ size: 19 }), null],
    ['report', 'Reporting', '▥', null],
    ['admin', 'Admin', wrench, null],
  ];
  return (
    <nav style={{ flex: '0 0 auto', display: 'flex', background: C.lt1, borderTop: '1px solid #EAEDEF' }}>
      {items.map(([k, label, icon, color]) => {
        const on = tab === k;
        return (
          <button
            key={k}
            type="button"
            onClick={() => onSelect(k)}
            style={{
              flex: 1,
              minWidth: 0,
              position: 'relative',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 3,
              padding: '11px 0 13px',
              color: color ?? (on ? C.accent1 : C.muted),
              opacity: color && !on ? 0.5 : 1,
              background: C.lt1,
            }}
          >
            <span style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 3, background: on ? (color ?? C.accent1) : 'transparent' }} />
            <span style={{ fontSize: 19, lineHeight: 1 }}>{icon}</span>
            {k === 'aiimport' && inboxCount > 0 && (
              <span aria-label={`${inboxCount} neue Aufgaben`} style={{ position: 'absolute', top: 5, left: 'calc(50% + 4px)', minWidth: 16, height: 16, padding: '0 4px', borderRadius: 8, background: C.critical, color: C.lt1, fontSize: 10, fontWeight: 700, lineHeight: '16px', textAlign: 'center' }}>
                {inboxCount > 99 ? '99+' : inboxCount}
              </span>
            )}
            {k === 'fokus' && focusActive && (
              <span aria-label="Aufgabe im Fokus" style={{ position: 'absolute', top: 7, left: 'calc(50% + 6px)', width: 8, height: 8, borderRadius: '50%', background: FOCUS_COLOR }} />
            )}
            {label !== '' && <span style={{ fontSize: 9, fontWeight: 700, letterSpacing: 0, whiteSpace: 'nowrap' }}>{label}</span>}
          </button>
        );
      })}
    </nav>
  );
}

/* ======================= DAILY TASKS ======================= */
type TaskSortKey = 'title' | 'dauer' | 'urgency' | 'importance' | 'prio';

const taskCellStyle: CSSProperties = {
  padding: '9px 6px',
  fontSize: 12,
  color: C.greyFooter,
  verticalAlign: 'top',
  whiteSpace: 'normal',
  wordBreak: 'break-word',
};
const taskNumCell: CSSProperties = {
  ...taskCellStyle,
  textAlign: 'right',
  whiteSpace: 'nowrap',
  fontVariantNumeric: 'tabular-nums',
};

/** Check button that archives a task ("Erledigt"), after confirmation. */
function TaskDoneButton({ todo, onComplete }: { todo: Todo; onComplete: (id: string) => void }) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onComplete(todo.id);
      }}
      title="Erledigt – ins Archiv verschieben"
      style={{
        flex: '0 0 auto',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 30,
        height: 30,
        padding: 0,
        border: '1px solid #2E8B3D',
        background: '#2E8B3D',
        color: C.lt1,
        cursor: 'pointer',
      }}
    >
      <svg width={15} height={15} viewBox="0 0 24 24" aria-hidden="true">
        <path d="M5 13l4 4L19 7" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  );
}

/** Sun icon used for the "Heute" tab and the mark-for-today button. */
function SunIcon({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ display: 'block' }}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
    </svg>
  );
}

const SUN_COLOR = '#E8B81E';

/** Toggle button that puts a task on / takes it off the "Heute" list. */
function TaskTodayButton({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      title={on ? 'Aus „Heute“ entfernen' : 'Für heute vormerken'}
      aria-pressed={on}
      style={{
        flex: '0 0 auto',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 30,
        height: 30,
        padding: 0,
        border: '1px solid ' + SUN_COLOR,
        background: on ? SUN_COLOR : C.lt1,
        color: on ? C.lt1 : SUN_COLOR,
        cursor: 'pointer',
      }}
    >
      <SunIcon size={16} />
    </button>
  );
}

/** The Tasks table: title (with project info, photo/checklist/sketch badges),
 *  Dauer/Frist/Wicht/Prio columns and the heute/erledigt actions. With `sort`
 *  the column headers are clickable. */
function TaskTable(props: {
  rows: Todo[];
  projects: Project[];
  /** prefix each title's info line with the task's category */
  withCategory: boolean;
  onEdit: (t: Todo) => void;
  onToggleToday: (id: string) => void;
  onComplete: (id: string) => void;
  sort?: { key: TaskSortKey; dir: 'asc' | 'desc'; onClick: (k: TaskSortKey) => void };
}) {
  const { rows, projects, withCategory, onEdit, onToggleToday, onComplete, sort } = props;
  const today = localISODate();

  const todayButton = (t: Todo) => <TaskTodayButton on={t.todayDay === today} onToggle={() => onToggleToday(t.id)} />;
  const erledigtButton = (t: Todo) => <TaskDoneButton todo={t} onComplete={onComplete} />;

  const th = (label: string, k: TaskSortKey, align: 'left' | 'right') => {
    const on = !!sort && sort.key === k;
    return (
      <th
        onClick={sort ? () => sort.onClick(k) : undefined}
        style={{
          textAlign: align,
          padding: '8px 6px',
          fontSize: 10,
          letterSpacing: '.05em',
          textTransform: 'uppercase',
          color: on ? C.accent1 : C.greyFooter,
          fontWeight: 700,
          cursor: sort ? 'pointer' : 'default',
          whiteSpace: 'nowrap',
          borderBottom: '2px solid ' + (on ? C.accent1 : '#E1E5E8'),
          userSelect: 'none',
        }}
      >
        {label}
        {sort && <span style={{ opacity: on ? 1 : 0.25 }}>{on ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ' ▲'}</span>}
      </th>
    );
  };

  return (
    <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
      <colgroup>
        <col style={{ width: '30%' }} />
        <col style={{ width: '14%' }} />
        <col style={{ width: '10%' }} />
        <col style={{ width: '10%' }} />
        <col style={{ width: '12%' }} />
        <col style={{ width: '24%' }} />
      </colgroup>
      <thead>
        <tr>
          {th('Titel', 'title', 'left')}
          {th('Dauer', 'dauer', 'right')}
          {th('Frist', 'urgency', 'right')}
          {th('Wicht', 'importance', 'right')}
          {th('Prio', 'prio', 'right')}
          <th style={{ borderBottom: '2px solid #E1E5E8' }} aria-label="Aktionen" />
        </tr>
      </thead>
      <tbody>
        {rows.map((t) => (
          <tr key={t.id} onClick={() => onEdit(t)} style={{ cursor: 'pointer', borderBottom: '1px solid #EAEDEF', background: t.zug ? ZUG_ROW_BG : undefined }}>
            <td style={{ ...taskCellStyle, color: C.dk1, fontWeight: 700 }}>
              {(() => {
                const pname = t.projectId ? projects.find((p) => p.id === t.projectId)?.name : null;
                const info = [...(withCategory ? [CATEGORY_LABELS[safeCategory(t.category)]] : []), ...(pname ? [pname] : [])];
                return info.length ? (
                  <div style={{ fontSize: 10, fontWeight: 500, color: C.muted, marginBottom: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{info.join(' · ')}</div>
                ) : null;
              })()}
              {t.title}
              <DueBadge due={t.dueDate} today={today} />
              {t.photo && (
                <span title="Foto vorhanden" aria-label="Foto vorhanden" style={{ marginLeft: 5, fontSize: 11 }}>📷</span>
              )}
              {(() => {
                const items = (t.checklist ?? []).filter((c) => c.text.trim() !== '');
                if (items.length === 0) return null;
                const done = items.filter((c) => c.done).length;
                return (
                  <div style={{ fontSize: 11, fontWeight: 500, color: C.muted, marginTop: 2 }}>
                    ✓ {done}/{items.length}
                  </div>
                );
              })()}
              {t.drawing && (
                <img
                  src={t.drawing}
                  alt="Skizze"
                  style={{ display: 'block', marginTop: 4, maxWidth: '100%', height: 28, objectFit: 'contain', objectPosition: 'left', border: '1px solid #EAEDEF' }}
                />
              )}
            </td>
            <td style={taskNumCell}>{fmtDur(t.plannedMin)}</td>
            <td style={taskNumCell} title={URGENCY_LABELS[t.urgency]}>{urgencyRank(t.urgency) + 1}</td>
            <td style={taskNumCell} title={IMPORTANCE_LABELS[t.importance]}>{t.importance + 1}</td>
            <td style={{ ...taskNumCell, color: C.dk1, fontWeight: 700 }}>{urgencyRank(t.urgency) + t.importance + 2}</td>
            <td style={{ ...taskCellStyle, padding: '6px 2px' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                {todayButton(t)}
                {erledigtButton(t)}
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/* ======================= MATRIX ======================= */
/** Eisenhower-style matrix: the fine urgency levels of a task are folded into
 *  three columns (später | bald | dringend) and the importance into two rows
 *  (wichtig | nicht wichtig). Urgency ids: 0 sofort, 1 max 2 Std, 2 heute,
 *  6 morgen = dringend; 3 "2 Tage", 4 "diese Woche" = bald; 5 später = später.
 *  Importance 0/1 (very high, high) counts as wichtig. */
type UrgencyLevel = 0 | 1 | 2; // 0 = später, 1 = bald, 2 = dringend
const MATRIX_COLS: { label: string; sub: string; level: UrgencyLevel }[] = [
  { label: 'später', sub: 'später', level: 0 },
  { label: 'bald', sub: '2 Tage, Woche', level: 1 },
  { label: 'dringend', sub: 'sofort … morgen', level: 2 },
];
const MATRIX_ROWS: { label: string; sub: string; important: boolean }[] = [
  { label: 'wichtig', sub: 'very high, high', important: true },
  { label: 'nicht wichtig', sub: 'medium … very low', important: false },
];
function urgencyLevel(t: Todo): UrgencyLevel {
  const u = URGENCY_ORDER[urgencyRank(t.urgency)];
  if (u === 0 || u === 1 || u === 2 || u === 6) return 2;
  if (u === 3 || u === 4) return 1;
  return 0;
}
function isImportant(t: Todo): boolean {
  return t.importance <= 1;
}
/** Field name and colour: red (dringend & wichtig) … green (später & nicht wichtig). */
function quadrant(level: UrgencyLevel, important: boolean): { name: string; color: string } {
  if (important) {
    if (level === 2) return { name: 'Sofort tun', color: 'hsl(0, 70%, 84%)' };
    if (level === 1) return { name: 'Vorbereiten', color: 'hsl(30, 75%, 84%)' };
    return { name: 'Planen', color: 'hsl(55, 75%, 82%)' };
  }
  if (level === 2) return { name: 'Delegieren', color: 'hsl(55, 75%, 82%)' };
  if (level === 1) return { name: 'Einplanen', color: 'hsl(80, 65%, 84%)' };
  return { name: 'Weglassen', color: 'hsl(120, 60%, 84%)' };
}
const CATEGORY_DOT: Record<TodoCategory, string> = { projekt: '#2B5FAE', akquise: '#19B3C6', intern: '#7B3FB8' };

/** Visual aid: open tasks in six fields (3 urgency levels × 2 importance levels). Each quadrant shows
 *  how many tasks sit there; tapping it lists them below. */
/** Default Fristigkeit/Wichtigkeit for a new task created from a matrix field
 *  (the fields span several levels – these are the typical ones; urgency ids:
 *  2 heute, 3 "2 Tage", 5 später; importance 1 high, 2 medium). */
function matrixPreset(level: UrgencyLevel, important: boolean): { urgency: number; importance: number } {
  return { urgency: level === 2 ? 2 : level === 1 ? 3 : 5, importance: important ? 1 : 2 };
}

function MatrixView(props: {
  state: AppState;
  onAdd: (preset: { urgency: number; importance: number }) => void;
  onEdit: (t: Todo) => void;
  onToggleToday: (id: string) => void;
  onComplete: (id: string) => void;
}) {
  const { state: s, onAdd, onEdit, onToggleToday, onComplete } = props;
  const [cat, setCat] = useState<'alle' | TodoCategory>('alle');
  const [query, setQuery] = useState('');
  const [sel, setSel] = useState<{ level: UrgencyLevel; important: boolean } | null>(null);
  const today = localISODate();
  const q = query.trim().toLowerCase();

  const projectName = (t: Todo) => (t.projectId ? s.projects.find((p) => p.id === t.projectId)?.name ?? '' : '');
  const inCat = s.todos.filter((t) => !t.archived && (cat === 'alle' || safeCategory(t.category) === cat));
  const matches = (t: Todo) => q === '' || (t.title + ' ' + projectName(t)).toLowerCase().includes(q);
  const visible = inCat.filter(matches);
  const inCell = (t: Todo, level: UrgencyLevel, important: boolean) => urgencyLevel(t) === level && isImportant(t) === important;
  const byPrio = (a: Todo, b: Todo) =>
    urgencyRank(a.urgency) + a.importance - (urgencyRank(b.urgency) + b.importance) || a.plannedMin - b.plannedMin || a.title.localeCompare(b.title, 'de');

  const list = sel ? visible.filter((t) => inCell(t, sel.level, sel.important)).sort(byPrio) : q !== '' ? visible.slice().sort(byPrio) : null;
  const listTitle = sel ? `${quadrant(sel.level, sel.important).name} · ${MATRIX_COLS[sel.level].label} × ${sel.important ? 'wichtig' : 'nicht wichtig'}` : 'Suchtreffer';

  const axisLabel: CSSProperties = { fontSize: 11, color: '#5E7184', lineHeight: 1.2 };
  const axisSub: CSSProperties = { display: 'block', fontSize: 9, color: C.muted };

  return (
    <section style={{ padding: '18px 14px 36px' }}>
      <div style={{ padding: '0 6px', marginBottom: 12 }}>
        <div style={{ fontSize: 11, letterSpacing: '.14em', textTransform: 'uppercase', color: C.greyFooter, fontWeight: 700 }}>Matrix</div>
        <div style={{ fontSize: 13, color: C.greyFooter, marginTop: 3 }}>Dringlichkeit × Wichtigkeit · Feld antippen</div>
      </div>

      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Aufgaben suchen …"
        aria-label="Aufgaben suchen"
        style={{ width: '100%', border: '1px solid #D5DBDF', background: C.lt2, padding: '9px 10px', fontSize: 16, color: C.dk1, outline: 'none' }}
      />
      <div style={{ display: 'flex', border: '1px solid #D5DBDF', background: C.lt2, overflow: 'hidden', margin: '8px 0 14px' }}>
        {([['alle', 'Alle'], ['projekt', 'Projekt'], ['akquise', 'Akquise'], ['intern', 'Intern']] as const).map(([k, lbl]) => (
          <button key={k} type="button" onClick={() => setCat(k)} style={{ flex: '1 1 auto', padding: '8px 3px', fontSize: 12, fontWeight: 700, textAlign: 'center', color: cat === k ? C.lt1 : '#5E7184', background: cat === k ? C.accent1 : 'transparent' }}>
            {lbl}
          </button>
        ))}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '62px repeat(3, minmax(0, 1fr))', gap: 2 }}>
        {MATRIX_ROWS.map((row) => (
          <Fragment key={row.label}>
            <div style={{ ...axisLabel, display: 'flex', alignItems: 'center', justifyContent: 'flex-end', textAlign: 'right', paddingRight: 6 }}>
              <span>{row.label}<span style={axisSub}>{row.sub}</span></span>
            </div>
            {MATRIX_COLS.map((col) => {
              const quad = quadrant(col.level, row.important);
              const all = inCat.filter((t) => inCell(t, col.level, row.important));
              const n = q === '' ? all.length : all.filter(matches).length;
              const on = !!sel && sel.level === col.level && sel.important === row.important;
              const cats = TASK_CATEGORIES.filter((c) => all.some((t) => safeCategory(t.category) === c));
              return (
                <button
                  key={col.label}
                  type="button"
                  onClick={() => setSel(on ? null : { level: col.level, important: row.important })}
                  aria-label={`${quad.name}: ${n} Aufgabe${n === 1 ? '' : 'n'}`}
                  aria-pressed={on}
                  style={{
                    minHeight: 104,
                    padding: '8px 4px',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                    background: quad.color,
                    outline: on ? '3px solid ' + C.accent1 : 'none',
                    outlineOffset: -1,
                    zIndex: on ? 1 : 0,
                    cursor: 'pointer',
                  }}
                >
                  <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: '.02em', textTransform: 'uppercase', color: 'rgba(14,23,33,.65)', textAlign: 'center', overflowWrap: 'anywhere' }}>{quad.name}</span>
                  <span style={{ minWidth: 30, height: 30, padding: '0 8px', borderRadius: 15, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 14, fontWeight: 700, background: n > 0 ? C.dk1 : 'rgba(255,255,255,.7)', color: n > 0 ? C.lt1 : C.muted }}>
                    {n}
                  </span>
                  <span style={{ display: 'flex', gap: 3, height: 6 }}>
                    {cats.map((c) => (
                      <span key={c} style={{ width: 6, height: 6, borderRadius: '50%', background: CATEGORY_DOT[c] }} />
                    ))}
                  </span>
                </button>
              );
            })}
          </Fragment>
        ))}
        <div />
        {MATRIX_COLS.map((col) => (
          <div key={col.label} style={{ ...axisLabel, textAlign: 'center', paddingTop: 4 }}>
            {col.label}
            <span style={axisSub}>{col.sub}</span>
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, fontSize: 11, color: '#5E7184', marginTop: 10 }}>
        {TASK_CATEGORIES.map((c) => (
          <span key={c} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <span style={{ width: 8, height: 8, borderRadius: '50%', background: CATEGORY_DOT[c] }} />
            {CATEGORY_LABELS[c]}
          </span>
        ))}
      </div>

      {list === null ? (
        <div style={{ fontSize: 11, color: C.muted, marginTop: 14 }}>Tippe auf ein Feld, um dessen Aufgaben zu sehen.</div>
      ) : (
        <div style={{ marginTop: 14, borderTop: '2px solid ' + C.accent1 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 0 4px' }}>
            <span style={{ fontSize: 13, fontWeight: 700, color: C.accent1 }}>{listTitle} ({list.length})</span>
            {sel && (
              <button type="button" onClick={() => setSel(null)} aria-label="Auswahl schließen" style={{ width: 30, height: 30, background: 'transparent', color: C.muted, fontSize: 15 }}>✕</button>
            )}
          </div>
          {sel && (
            <button
              type="button"
              onClick={() => onAdd(matrixPreset(sel.level, sel.important))}
              style={{ width: '100%', margin: '4px 0 8px', padding: '9px 12px', background: C.accent1, color: C.lt1, fontSize: 12, fontWeight: 700, letterSpacing: '.04em', textTransform: 'uppercase' }}
            >
              + Aufgabe in „{quadrant(sel.level, sel.important).name}“
            </button>
          )}
          {list.length === 0 ? (
            <div style={{ fontSize: 12, color: C.muted, padding: '4px 0' }}>Keine Aufgaben.</div>
          ) : (
            list.map((t) => {
              const pname = projectName(t);
              const level = `${URGENCY_LABELS[URGENCY_ORDER[urgencyRank(t.urgency)]]} / ${IMPORTANCE_LABELS[Math.min(Math.max(t.importance, 0), IMPORTANCE_LABELS.length - 1)]}`;
              const info = [CATEGORY_LABELS[safeCategory(t.category)], ...(pname ? [pname] : []), level];
              return (
                <div
                  key={t.id}
                  onClick={() => onEdit(t)}
                  style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '9px 0', borderBottom: '1px solid #EAEDEF', cursor: 'pointer', background: t.zug ? ZUG_ROW_BG : undefined }}
                >
                  <div style={{ flex: '1 1 auto', minWidth: 0, fontSize: 14, fontWeight: 700, color: C.dk1, lineHeight: 1.3 }}>
                    <div style={{ fontSize: 10, fontWeight: 500, color: C.muted, marginBottom: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{info.join(' · ')}</div>
                    {t.title || <span style={{ color: C.muted, fontWeight: 500 }}>(ohne Titel)</span>}
                    <DueBadge due={t.dueDate} today={today} />
                  </div>
                  <div style={{ flex: '0 0 auto', fontSize: 12, color: '#5E7184', fontVariantNumeric: 'tabular-nums' }}>{fmtDur(t.plannedMin)}</div>
                  <TaskTodayButton on={t.todayDay === today} onToggle={() => onToggleToday(t.id)} />
                  <TaskDoneButton todo={t} onComplete={onComplete} />
                </div>
              );
            })
          )}
        </div>
      )}
    </section>
  );
}

/* ======================= FOKUS ======================= */
const FOCUS_COLOR = '#6A3BB5';

/** Target icon for the Fokus tab and the focus buttons. */
function FocusIcon({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true" style={{ display: 'block' }}>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="4.5" />
      <circle cx="12" cy="12" r="1" fill="currentColor" />
    </svg>
  );
}

/** Button that puts a task in focus (filled when it is the focus task). */
function TaskFocusButton({ on, onFocus }: { on: boolean; onFocus: () => void }) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        if (!on) onFocus();
      }}
      title={on ? 'Im Fokus' : 'In den Fokus nehmen'}
      aria-pressed={on}
      style={{ flex: '0 0 auto', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 30, height: 30, padding: 0, border: '1px solid ' + FOCUS_COLOR, background: on ? FOCUS_COLOR : C.lt1, color: on ? C.lt1 : FOCUS_COLOR, cursor: on ? 'default' : 'pointer' }}
    >
      <FocusIcon size={16} />
    </button>
  );
}

/** Done activities sink to the bottom, open ones keep their order. */
function sinkDone(cl: ChecklistItem[]): ChecklistItem[] {
  return [...cl.filter((c) => !c.done), ...cl.filter((c) => c.done)];
}

/** The single task the user is actively working on, with the extra working
 *  fields (Ziel, Ergebnisobjekt, Kunde, Aktivitäten) and the log. Every change
 *  is saved right away. */
function FokusView(props: {
  state: AppState;
  todo: Todo | null;
  onPatch: (id: string, patch: Partial<Todo>) => void;
  onAddLog: (id: string, entry: TodoLogEntry) => void;
  onPause: (id: string) => void;
  onComplete: (id: string) => void;
  onEdit: (t: Todo) => void;
  onFocus: (id: string) => void;
}) {
  const { state: s, todo: t, onPatch, onAddLog, onPause, onComplete, onEdit, onFocus } = props;
  const [newAct, setNewAct] = useState('');
  const [newLog, setNewLog] = useState('');
  const today = localISODate();

  const label = (txt: string, hint?: string) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, fontSize: 11, letterSpacing: '.12em', textTransform: 'uppercase', color: C.greyFooter, fontWeight: 700, margin: '16px 0 6px' }}>
      <span>{txt}</span>
      {hint && <span style={{ letterSpacing: 0, textTransform: 'none', fontWeight: 500, color: C.muted }}>{hint}</span>}
    </div>
  );
  const field: CSSProperties = { width: '100%', border: '1px solid #D5DBDF', background: C.lt2, padding: '9px 10px', fontSize: 16, color: C.dk1, outline: 'none', fontFamily: 'inherit' };
  const header = (
    <div style={{ marginBottom: 14 }}>
      <div style={{ fontSize: 11, letterSpacing: '.14em', textTransform: 'uppercase', color: C.greyFooter, fontWeight: 700 }}>Fokus</div>
      <div style={{ fontSize: 13, color: C.greyFooter, marginTop: 3 }}>Eine Aufgabe, an der du gerade arbeitest</div>
    </div>
  );

  if (!t) {
    const suggestions = s.todos
      .filter((x) => !x.archived && x.todayDay === today)
      .sort((a, b) => (a.todaySort ?? 0) - (b.todaySort ?? 0))
      .slice(0, 3);
    return (
      <section style={{ padding: '18px 20px 36px' }}>
        {header}
        <div style={{ border: '2px dashed #D5DBDF', padding: '22px 16px', textAlign: 'center', color: C.greyFooter, fontSize: 14, lineHeight: 1.45 }}>
          <div style={{ display: 'flex', justifyContent: 'center', color: FOCUS_COLOR, marginBottom: 6 }}><FocusIcon size={30} /></div>
          Gerade ist keine Aufgabe im Fokus.
          <br />
          {suggestions.length ? 'Wähle die nächste aus deiner Heute-Liste:' : 'Tippe in „Heute“ oder im Aufgaben-Dialog auf ◎.'}
        </div>
        {suggestions.length > 0 && (
          <div style={{ marginTop: 12 }}>
            {suggestions.map((x, i) => {
              const pname = x.projectId ? s.projects.find((p) => p.id === x.projectId)?.name : null;
              return (
                <div key={x.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '9px 0', borderBottom: '1px solid #EAEDEF' }}>
                  <div style={{ flex: '0 0 auto', width: 22, fontSize: 13, fontWeight: 700, color: C.accent1 }}>{i + 1}.</div>
                  <div style={{ flex: '1 1 auto', minWidth: 0, fontSize: 14, fontWeight: 700, color: C.dk1 }}>
                    <div style={{ fontSize: 10, fontWeight: 500, color: C.muted }}>{[CATEGORY_LABELS[safeCategory(x.category)], ...(pname ? [pname] : [])].join(' · ')}</div>
                    {x.title || '(ohne Titel)'}
                  </div>
                  <TaskFocusButton on={false} onFocus={() => onFocus(x.id)} />
                </div>
              );
            })}
          </div>
        )}
      </section>
    );
  }

  const pname = t.projectId ? s.projects.find((p) => p.id === t.projectId)?.name : null;
  const acts = t.checklist ?? [];
  const done = acts.filter((a) => a.done).length;
  const customers = Array.from(new Set(s.todos.map((x) => (x.customer ?? '').trim()).filter((c) => c !== ''))).sort((a, b) => a.localeCompare(b, 'de'));
  const setActs = (next: ChecklistItem[]) => onPatch(t.id, { checklist: sinkDone(next) });
  const dueDays = t.dueDate ? daysUntil(t.dueDate, today) : null;

  function addAct() {
    const text = newAct.trim();
    if (!text) return;
    setActs([...acts, { text, done: false }]);
    setNewAct('');
  }
  function addLog() {
    const text = newLog.trim();
    if (!text || !t) return;
    onAddLog(t.id, { at: new Date().toISOString(), text });
    setNewLog('');
  }
  const chip: CSSProperties = { fontSize: 11, padding: '3px 7px', background: 'rgba(255,255,255,.18)', fontWeight: 700 };

  return (
    <section style={{ padding: '0 20px 36px' }}>
      <div style={{ background: FOCUS_COLOR, color: C.lt1, padding: '14px 20px', margin: '0 -20px 4px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10, letterSpacing: '.12em', textTransform: 'uppercase', opacity: 0.85 }}>
          <FocusIcon size={12} /> Im Fokus
        </div>
        <div style={{ fontSize: 19, fontWeight: 700, margin: '4px 0 6px', lineHeight: 1.25 }}>{t.title || '(ohne Titel)'}</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
          <span style={chip}>{[CATEGORY_LABELS[safeCategory(t.category)], ...(pname ? [pname] : [])].join(' · ')}</span>
          <span style={chip}>{fmtDur(t.plannedMin)}</span>
          <span style={chip}>{URGENCY_LABELS[URGENCY_ORDER[urgencyRank(t.urgency)]]} / {IMPORTANCE_LABELS[t.importance] ?? ''}</span>
          {t.dueDate && dueDays !== null && (
            <span style={dueDays < 0 ? { ...chip, background: C.lt1, color: C.critical } : chip}>
              📅 {dueDays < 0 ? `überfällig seit ${fmtDayShort(t.dueDate)}` : dueDays === 0 ? 'fällig heute' : `fällig ${fmtDayShort(t.dueDate)}`}
            </span>
          )}
        </div>
        <div style={{ height: 6, background: 'rgba(255,255,255,.25)', marginTop: 10 }}>
          <div style={{ height: '100%', width: `${acts.length ? (done / acts.length) * 100 : 0}%`, background: C.lt1 }} />
        </div>
        <div style={{ fontSize: 11, marginTop: 4, opacity: 0.85 }}>{acts.length ? `${done} von ${acts.length} Aktivitäten erledigt` : 'Noch keine Aktivitäten'}</div>
      </div>

      {label('Ziel', 'Was soll erreicht werden?')}
      <textarea
        value={t.goal ?? ''}
        onChange={(e) => onPatch(t.id, { goal: e.target.value })}
        placeholder="z. B. freigabefähiges Angebot …"
        style={{ ...field, height: 58, resize: 'none', lineHeight: 1.35 }}
      />

      {label('Ergebnisobjekt', 'Was liegt am Ende vor?')}
      <input type="text" value={t.deliverable ?? ''} onChange={(e) => onPatch(t.id, { deliverable: e.target.value })} placeholder="z. B. Angebot als PDF" style={field} />

      {label('Kunde')}
      <input type="text" list="tk-customers" value={t.customer ?? ''} onChange={(e) => onPatch(t.id, { customer: e.target.value })} placeholder="z. B. BMW AG – Einkauf" style={field} />
      <datalist id="tk-customers">
        {customers.map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>

      {label('Aktivitäten', acts.length ? `${done}/${acts.length}` : undefined)}
      {acts.map((a, i) => (
        // key by text (+ occurrence) so a row keeps its identity when done items sink down
        <div key={a.text + '#' + acts.slice(0, i).filter((x) => x.text === a.text).length} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 0', borderBottom: '1px solid #EAEDEF', fontSize: 14 }}>
          <input
            type="checkbox"
            checked={a.done}
            onChange={() => setActs(acts.map((x, k) => (k === i ? { ...x, done: !x.done } : x)))}
            aria-label={a.text}
            style={{ width: 20, height: 20, flex: '0 0 auto', accentColor: FOCUS_COLOR }}
          />
          <span style={{ flex: '1 1 auto', minWidth: 0, overflowWrap: 'anywhere', color: a.done ? C.muted : C.dk1, textDecoration: a.done ? 'line-through' : 'none' }}>{a.text}</span>
          <button type="button" onClick={() => setActs(acts.filter((_, k) => k !== i))} title="Aktivität löschen" aria-label="Aktivität löschen" style={{ flex: '0 0 auto', width: 26, height: 26, background: 'transparent', color: C.critical, fontWeight: 700 }}>
            ✕
          </button>
        </div>
      ))}
      <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
        <input type="text" value={newAct} onChange={(e) => setNewAct(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') addAct(); }} placeholder="Nächster Schritt …" style={{ ...field, flex: '1 1 auto', minWidth: 0 }} />
        <button type="button" onClick={addAct} disabled={newAct.trim() === ''} aria-label="Aktivität hinzufügen" style={{ flex: '0 0 auto', width: 44, background: newAct.trim() === '' ? '#C7CFD4' : C.accent1, color: C.lt1, fontSize: 18, fontWeight: 700 }}>+</button>
      </div>

      {label('Log', 'Was wurde gemacht?')}
      <div style={{ display: 'flex', gap: 6 }}>
        <input type="text" value={newLog} onChange={(e) => setNewLog(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') addLog(); }} placeholder="Kurz notieren …" style={{ ...field, flex: '1 1 auto', minWidth: 0 }} />
        <button type="button" onClick={addLog} disabled={newLog.trim() === ''} style={{ flex: '0 0 auto', padding: '0 14px', background: newLog.trim() === '' ? '#C7CFD4' : C.accent1, color: C.lt1, fontSize: 12, fontWeight: 700 }}>OK</button>
      </div>
      {(t.log ?? []).length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 8 }}>
          {(t.log ?? []).map((e, i) => (
            <div key={i} style={{ display: 'flex', gap: 8, fontSize: 13, lineHeight: 1.4 }}>
              <span style={{ flex: '0 0 auto', color: C.muted, fontSize: 11, fontVariantNumeric: 'tabular-nums' }}>{fmtLogTime(e.at)}</span>
              <span style={{ flex: '1 1 auto', color: C.dk1, overflowWrap: 'anywhere' }}>{e.text}</span>
            </div>
          ))}
        </div>
      )}
      <div style={{ fontSize: 11, color: '#2E8B3D', fontWeight: 700, marginTop: 10 }}>✓ Änderungen werden automatisch gespeichert</div>

      <div style={{ display: 'flex', gap: 8, marginTop: 18 }}>
        <button type="button" onClick={() => onPause(t.id)} style={{ flex: 1, padding: '12px 6px', background: C.lt2, color: C.dk1, fontSize: 13, fontWeight: 700 }}>Pausieren</button>
        <button type="button" onClick={() => onEdit(t)} style={{ flex: 1, padding: '12px 6px', background: C.lt2, color: C.accent1, fontSize: 13, fontWeight: 700 }}>Alle Details</button>
        <button type="button" onClick={() => onComplete(t.id)} style={{ flex: 1, padding: '12px 6px', background: '#2E8B3D', color: C.lt1, fontSize: 13, fontWeight: 700 }}>✓ Erledigt</button>
      </div>
    </section>
  );
}

/* ======================= HEUTE ======================= */
/** The "Heute" list: tasks marked for today, in the user's own order. Rows are
 *  re-ordered by dragging the grip; while dragging only an insertion bar shows
 *  the drop position – the list itself changes on release. */
function TodayView(props: {
  state: AppState;
  onEdit: (t: Todo) => void;
  onToggleToday: (id: string) => void;
  onReorder: (ids: string[]) => void;
  onComplete: (id: string) => void;
  focusId: string | null;
  onFocus: (id: string) => void;
}) {
  const { state: s, onEdit, onToggleToday, onReorder, onComplete, focusId, onFocus } = props;
  const today = localISODate();
  const rows = s.todos
    .filter((t) => !t.archived && t.todayDay === today)
    .sort((a, b) => (a.todaySort ?? 0) - (b.todaySort ?? 0) || a.title.localeCompare(b.title, 'de'));
  const totalMin = rows.reduce((sum, t) => sum + t.plannedMin, 0);

  const rowRefs = useRef<(HTMLDivElement | null)[]>([]);
  // active drag: index of the grabbed row, the insertion slot (0..rows.length),
  // pointer position and the grabbed row's geometry for the floating copy
  const [drag, setDrag] = useState<{ from: number; slot: number; y: number; offset: number; left: number; width: number } | null>(null);
  const dragRef = useRef(drag);
  dragRef.current = drag;
  // set briefly after a drop so the click that follows the release doesn't open the editor
  const justDroppedRef = useRef(false);
  const idsRef = useRef<string[]>([]);
  idsRef.current = rows.map((t) => t.id);

  function slotAt(y: number): number {
    const els = rowRefs.current.slice(0, idsRef.current.length);
    for (let k = 0; k < els.length; k++) {
      const r = els[k]?.getBoundingClientRect();
      if (r && y < r.top + r.height / 2) return k;
    }
    return els.length;
  }

  useEffect(() => {
    if (!drag) return;
    function move(e: PointerEvent) {
      e.preventDefault();
      const d = dragRef.current;
      if (!d) return;
      // auto-scroll the list when the finger gets close to the top/bottom edge
      const scroller = rowRefs.current[0]?.closest('.tk-scroll') as HTMLElement | null;
      if (scroller) {
        const b = scroller.getBoundingClientRect();
        if (e.clientY < b.top + 40) scroller.scrollTop -= 12;
        else if (e.clientY > b.bottom - 40) scroller.scrollTop += 12;
      }
      setDrag({ ...d, y: e.clientY, slot: slotAt(e.clientY) });
    }
    function up() {
      const d = dragRef.current;
      setDrag(null);
      if (!d) return;
      justDroppedRef.current = true;
      window.setTimeout(() => { justDroppedRef.current = false; }, 0);
      if (d.slot === d.from || d.slot === d.from + 1) return;
      const ids = idsRef.current.slice();
      const [m] = ids.splice(d.from, 1);
      ids.splice(d.slot > d.from ? d.slot - 1 : d.slot, 0, m);
      onReorder(ids);
    }
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    // listeners only need re-binding when a drag starts or ends
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag !== null]);

  function startDrag(e: React.PointerEvent, i: number) {
    e.preventDefault();
    e.stopPropagation();
    const el = rowRefs.current[i];
    if (!el) return;
    const r = el.getBoundingClientRect();
    setDrag({ from: i, slot: i, y: e.clientY, offset: e.clientY - r.top, left: r.left, width: r.width });
  }

  const showBar = (k: number) => !!drag && k === drag.slot && drag.slot !== drag.from && drag.slot !== drag.from + 1;
  const bar = (
    <div style={{ position: 'relative', height: 3, margin: '-1.5px 0', background: C.accent2, zIndex: 2 }}>
      <span style={{ position: 'absolute', left: -4, top: -3, width: 9, height: 9, borderRadius: '50%', background: C.accent2 }} />
      <span style={{ position: 'absolute', right: -4, top: -3, width: 9, height: 9, borderRadius: '50%', background: C.accent2 }} />
    </div>
  );

  const rowContent = (t: Todo, i: number, interactive: boolean) => {
    const pname = t.projectId ? s.projects.find((p) => p.id === t.projectId)?.name : null;
    const info = [CATEGORY_LABELS[safeCategory(t.category)], ...(pname ? [pname] : [])];
    return (
      <>
        <div
          onPointerDown={interactive ? (e) => startDrag(e, i) : undefined}
          onClick={(e) => e.stopPropagation()}
          title="Ziehen zum Umsortieren"
          aria-label="Ziehen zum Umsortieren"
          style={{ flex: '0 0 auto', width: 30, alignSelf: 'stretch', display: 'flex', alignItems: 'center', justifyContent: 'center', color: C.muted, fontSize: 20, cursor: 'grab', touchAction: 'none', userSelect: 'none', WebkitUserSelect: 'none' }}
        >
          ⠿
        </div>
        <div style={{ flex: '0 0 auto', width: 22, fontSize: 13, fontWeight: 700, color: C.accent1 }}>{i + 1}.</div>
        <div style={{ flex: '1 1 auto', minWidth: 0, fontSize: 14, fontWeight: 700, color: C.dk1, lineHeight: 1.3 }}>
          <div style={{ fontSize: 10, fontWeight: 500, color: C.muted, marginBottom: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{info.join(' · ')}</div>
          {t.title || <span style={{ color: C.muted, fontWeight: 500 }}>(ohne Titel)</span>}
          <DueBadge due={t.dueDate} today={today} />
          {t.photo && <span title="Foto vorhanden" style={{ marginLeft: 5, fontSize: 11 }}>📷</span>}
        </div>
        <div style={{ flex: '0 0 auto', fontSize: 12, color: '#5E7184', fontVariantNumeric: 'tabular-nums' }}>{fmtDur(t.plannedMin)}</div>
        <TaskFocusButton on={focusId === t.id} onFocus={() => onFocus(t.id)} />
        <TaskTodayButton on={true} onToggle={() => onToggleToday(t.id)} />
        <TaskDoneButton todo={t} onComplete={onComplete} />
      </>
    );
  };
  const rowStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, padding: '8px 4px 8px 0', borderBottom: '1px solid #EAEDEF', background: C.lt1 };

  return (
    <section style={{ padding: '18px 20px 36px' }}>
      <div style={{ marginBottom: 16 }}>
        <div style={{ fontSize: 11, letterSpacing: '.14em', textTransform: 'uppercase', color: C.greyFooter, fontWeight: 700 }}>Heute</div>
        <div style={{ fontSize: 13, color: C.greyFooter, marginTop: 3 }}>
          Deine Reihenfolge für heute{rows.length > 0 ? ` · ${rows.length} Aufgabe${rows.length === 1 ? '' : 'n'} · ${fmtDur(totalMin)}` : ''}
        </div>
      </div>

      {rows.length === 0 ? (
        <div style={{ fontSize: 13, color: C.muted, padding: '8px 0' }}>Noch nichts für heute – markiere Aufgaben im Reiter „Tasks“ mit ☀.</div>
      ) : (
        <>
          <div style={{ borderTop: '1px solid #EAEDEF', userSelect: drag ? 'none' : undefined, WebkitUserSelect: drag ? 'none' : undefined }}>
            {rows.map((t, i) => (
              <div key={t.id}>
                {showBar(i) && bar}
                <div
                  ref={(el) => { rowRefs.current[i] = el; }}
                  onClick={() => { if (!drag && !justDroppedRef.current) onEdit(t); }}
                  style={{ ...rowStyle, cursor: 'pointer', background: t.zug ? ZUG_ROW_BG : C.lt1, opacity: drag && drag.from === i ? 0.35 : 1 }}
                >
                  {rowContent(t, i, true)}
                </div>
              </div>
            ))}
            {showBar(rows.length) && bar}
          </div>
          <div style={{ fontSize: 11, color: C.muted, marginTop: 12, lineHeight: 1.4 }}>
            Am Griff ⠿ ziehen zum Umsortieren · ◎ = in den Fokus nehmen · ☀ nimmt die Aufgabe aus „Heute“ heraus (sie bleibt in Tasks) · Zeile tippen zum Bearbeiten · Die Liste wird um Mitternacht geleert.
          </div>
        </>
      )}

      {drag && rows[drag.from] && (
        <div
          style={{ ...rowStyle, position: 'fixed', left: drag.left, width: drag.width, top: drag.y - drag.offset, zIndex: 50, pointerEvents: 'none', boxShadow: '0 6px 20px rgba(14,23,33,.25)', opacity: 0.95 }}
        >
          {rowContent(rows[drag.from], drag.from, false)}
        </div>
      )}
    </section>
  );
}

function DailyTasksView(props: {
  state: AppState;
  onAdd: () => void;
  onEdit: (t: Todo) => void;
  onToggleToday: (id: string) => void;
  onComplete: (id: string) => void;
}) {
  const { state: s, onAdd, onEdit, onToggleToday, onComplete } = props;
  const provisional = s.todos.filter((t) => !t.archived && t.title.trim() === '');
  const [sortKey, setSortKey] = useState<TaskSortKey>(() => (localStorage.getItem(TASK_LIST_MODE_KEY) === 'frist' ? 'urgency' : 'prio'));
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  // display mode: grouped by category vs. one flat list (sorted by priority or urgency)
  type TaskListMode = 'kategorien' | 'liste' | 'frist';
  const [listMode, setListMode] = useState<TaskListMode>(() => {
    const stored = localStorage.getItem(TASK_LIST_MODE_KEY);
    return stored === 'liste' || stored === 'frist' ? stored : 'kategorien';
  });
  function switchMode(m: TaskListMode) {
    setListMode(m);
    // the flat modes come with their matching default sort (columns stay clickable)
    if (m === 'liste') { setSortKey('prio'); setSortDir('asc'); }
    if (m === 'frist') { setSortKey('urgency'); setSortDir('asc'); }
    try { localStorage.setItem(TASK_LIST_MODE_KEY, m); } catch { /* private mode etc. */ }
  }

  const keyVal: Record<TaskSortKey, (t: Todo) => number | string> = {
    title: (t) => t.title.toLowerCase(),
    dauer: (t) => t.plannedMin,
    urgency: (t) => urgencyRank(t.urgency),
    importance: (t) => t.importance,
    prio: (t) => urgencyRank(t.urgency) + t.importance,
  };
  const cmp = (a: Todo, b: Todo) => {
    // 2-minute tasks are always pinned to the top, regardless of the chosen sort
    const pa = a.plannedMin === 2 ? 0 : 1;
    const pb = b.plannedMin === 2 ? 0 : 1;
    if (pa !== pb) return pa - pb;
    const va = keyVal[sortKey](a);
    const vb = keyVal[sortKey](b);
    let r = va < vb ? -1 : va > vb ? 1 : 0;
    r = sortDir === 'asc' ? r : -r;
    // gleicher Sortierwert (z. B. gleiche Priorität) → geplante Dauer aufsteigend
    if (r === 0) r = a.plannedMin - b.plannedMin;
    return r;
  };

  function clickSort(k: TaskSortKey) {
    if (k === sortKey) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortKey(k);
      setSortDir('asc');
    }
  }

  // "concrete" tasks (with a title) are shown in the tables; title-less ones are provisional
  const concrete = s.todos.filter((t) => !t.archived && t.title.trim() !== '');

  /** The sortable task table; withCategory prefixes each title with its
   *  category (used by the flat priority list). */
  const taskTable = (rows: Todo[], withCategory: boolean) => (
    <TaskTable
      rows={rows}
      projects={s.projects}
      withCategory={withCategory}
      onEdit={onEdit}
      onToggleToday={onToggleToday}
      onComplete={onComplete}
      sort={{ key: sortKey, dir: sortDir, onClick: clickSort }}
    />
  );

  const categoryTable = (cat: TodoCategory) => {
    const rows = concrete.filter((t) => safeCategory(t.category) === cat).sort(cmp);
    return (
      <div key={cat} style={{ marginBottom: 22 }}>
        <div style={{ fontSize: 11, letterSpacing: '.12em', textTransform: 'uppercase', color: C.accent1, fontWeight: 700, marginBottom: 8 }}>
          {CATEGORY_LABELS[cat]} <span style={{ color: C.muted }}>({rows.length})</span>
        </div>
        {rows.length === 0 ? (
          <div style={{ fontSize: 12, color: C.muted, padding: '2px 0 4px' }}>Keine Aufgaben.</div>
        ) : (
          taskTable(rows, false)
        )}
      </div>
    );
  };

  const modeBar = (
    <div style={{ display: 'flex', border: '1px solid #D5DBDF', background: C.lt2, overflow: 'hidden', marginBottom: 18 }}>
      {([['kategorien', 'Kategorien'], ['liste', 'Priorität'], ['frist', 'Fristigkeit']] as const).map(([k, lbl]) => (
        <button key={k} type="button" onClick={() => switchMode(k)} style={{ flex: '1 1 auto', padding: '8px 3px', fontSize: 12, fontWeight: 700, textAlign: 'center', color: listMode === k ? C.lt1 : '#5E7184', background: listMode === k ? C.accent1 : 'transparent' }}>
          {lbl}
        </button>
      ))}
    </div>
  );

  return (
    <section style={{ padding: '18px 20px 36px' }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 14, marginBottom: 16 }}>
        <div>
          <div style={{ fontSize: 11, letterSpacing: '.14em', textTransform: 'uppercase', color: C.greyFooter, fontWeight: 700 }}>Tasks</div>
          <div style={{ fontSize: 13, color: C.greyFooter, marginTop: 3 }}>Alle offenen Aufgaben · ☀ = für heute vormerken</div>
        </div>
        <button type="button" onClick={onAdd} style={{ flex: '0 0 auto', padding: '9px 14px', background: C.accent1, color: C.lt1, fontSize: 12, fontWeight: 700, letterSpacing: '.04em', textTransform: 'uppercase', whiteSpace: 'nowrap' }}>
          + Aufgabe
        </button>
      </div>

      {s.todos.filter((t) => !t.archived).length === 0 ? (
        <div style={{ fontSize: 13, color: C.muted, padding: '8px 0' }}>Noch keine Aufgaben – lege mit „+ Aufgabe" eine an.</div>
      ) : (
        <>
          {modeBar}

          {listMode === 'kategorien' ? (
            (['projekt', 'akquise', 'intern'] as TodoCategory[]).map((c) => categoryTable(c))
          ) : (
            <div style={{ marginBottom: 22 }}>
              {concrete.length === 0 ? (
                <div style={{ fontSize: 12, color: C.muted, padding: '2px 0 4px' }}>Keine Aufgaben.</div>
              ) : (
                taskTable(concrete.slice().sort(cmp), true)
              )}
            </div>
          )}

          {provisional.length > 0 && (
            <div style={{ marginBottom: 22 }}>
              <div style={{ fontSize: 11, letterSpacing: '.12em', textTransform: 'uppercase', color: C.accent1, fontWeight: 700, marginBottom: 8 }}>
                Vorläufig <span style={{ color: C.muted }}>({provisional.length})</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {provisional.map((t) => (
                  <div
                    key={t.id}
                    onClick={() => onEdit(t)}
                    style={{ display: 'flex', alignItems: 'center', gap: 10, border: '1px solid #E1E5E8', background: t.zug ? ZUG_ROW_BG : C.lt1, padding: '8px 10px', cursor: 'pointer' }}
                  >
                    {t.drawing ? (
                      <img src={t.drawing} alt="Skizze" style={{ height: 40, maxWidth: '70%', objectFit: 'contain', objectPosition: 'left' }} />
                    ) : (
                      <span style={{ fontSize: 13, color: C.muted }}>(ohne Titel)</span>
                    )}
                    <span style={{ flex: '1 1 auto' }} />
                    <TaskTodayButton on={t.todayDay === localISODate()} onToggle={() => onToggleToday(t.id)} />
                    <TaskDoneButton todo={t} onComplete={onComplete} />
                  </div>
                ))}
              </div>
              <div style={{ fontSize: 11, color: C.muted, marginTop: 8 }}>
                Nur skizziert – tippen, um später zu konkretisieren (Titel, Zeit, Fristigkeit …).
              </div>
            </div>
          )}

          <div style={{ fontSize: 11, color: C.muted, marginTop: 2 }}>
            Frist/Wichtigkeit: 1 = höchste (Frist 1 = sofort, Wichtigkeit 1 = very high) · Prio = Frist + Wichtigkeit · Spaltenkopf tippen zum Sortieren · Zeile tippen zum Bearbeiten · ☀ = für heute vormerken.
          </div>
        </>
      )}
    </section>
  );
}

function fmtDayShort(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' });
}

/** Light tint applied to a whole row when the task is "im Zug erledigbar". */
const ZUG_ROW_BG = '#E1F5F9';

function TaskPill({ text, on, onClick, grow }: { text: string; on: boolean; onClick: () => void; grow?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        flex: grow ? '1 1 0' : '0 0 auto',
        padding: '8px 12px',
        fontSize: 12,
        fontWeight: 700,
        whiteSpace: 'nowrap',
        border: '1px solid ' + (on ? C.accent1 : '#D5DBDF'),
        color: on ? C.lt1 : '#5E7184',
        background: on ? C.accent1 : C.lt1,
        cursor: 'pointer',
      }}
    >
      {text}
    </button>
  );
}

/** Date + time of a log entry, e.g. "13.07.2026 14:32". */
function fmtLogTime(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const date = d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
  const time = d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  return `${date} ${time}`;
}

/** Downscale a captured photo to max 1280px and re-encode as JPEG so the data
 *  URL stays small enough for the todos row and the localStorage fallback. */
function compressPhoto(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const max = 1280;
      const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.max(1, Math.round(img.naturalWidth * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) { reject(new Error('canvas')); return; }
      ctx.drawImage(img, 0, 0, w, h);
      resolve(canvas.toDataURL('image/jpeg', 0.75));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode')); };
    img.src = url;
  });
}

/* ======================= AI-IMPORT ======================= */
/** Review state of one inbox item (edits the user made before taking it over). */
interface InboxEdit {
  projectId?: string | null;
  dueDate?: string | null;
  urgency?: number | null;
  importance?: number | null;
}

const IMPORT_LABELS = { urgency: URGENCY_LABELS, importance: IMPORTANCE_LABELS, durations: DURATION_OPTIONS };

/** "AI-Import" tab: tasks proposed by an AI (meinGPT via the MCP server, or a
 *  pasted JSON block) wait here. Each one can be adjusted (Projekt, Fälligkeit,
 *  Fristigkeit, Wichtigkeit) and then taken over into "Tasks" or rejected. */
function AIImportView(props: {
  projects: Project[];
  todos: Todo[];
  inbox: InboxItem[];
  onAdd: (items: InboxItem[]) => void;
  onTake: (entries: { inboxId: string; todo: Todo }[], markToday: boolean) => void;
  onReject: (id: string) => void;
}) {
  const { projects, todos, inbox, onAdd, onTake, onReject } = props;
  const active = projects.filter((p) => !p.archived).sort((a, b) => TASK_CATEGORIES.indexOf(a.category) - TASK_CATEGORIES.indexOf(b.category) || a.sort - b.sort);
  const today = localISODate();
  const [edits, setEdits] = useState<Record<string, InboxEdit>>({});
  const [markToday, setMarkToday] = useState(false);
  const [taken, setTaken] = useState(0);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [rejectId, setRejectId] = useState<string | null>(null);

  const openTitles = new Set(todos.filter((t) => !t.archived).map((t) => t.title.trim().toLowerCase()));

  // each inbox item with its validated candidate and the user's edits applied
  const rows = inbox
    .map((item) => {
      const base = candidateFromRaw(item.payload, IMPORT_LABELS);
      if (!base) return null;
      const e = edits[item.id] ?? {};
      const match = active.find((p) => p.name.trim().toLowerCase() === base.projectName.toLowerCase());
      const c: ImportCandidate = {
        ...base,
        dueDate: e.dueDate !== undefined ? e.dueDate : base.dueDate,
        urgency: e.urgency !== undefined ? e.urgency : base.urgency,
        importance: e.importance !== undefined ? e.importance : base.importance,
      };
      const projectId = e.projectId !== undefined ? e.projectId : match?.id ?? null;
      return { item, c, projectId, unmatched: !match, duplicate: openTitles.has(base.title.toLowerCase()) };
    })
    .filter((r): r is NonNullable<typeof r> => r !== null);
  // inbox rows whose payload is unusable (no title) – offer to discard them
  const broken = inbox.filter((item) => !candidateFromRaw(item.payload, IMPORT_LABELS));

  function edit(id: string, patch: InboxEdit) {
    setEdits((cur) => ({ ...cur, [id]: { ...cur[id], ...patch } }));
  }

  function toTodo(r: (typeof rows)[number], n: number): Todo {
    const p = projects.find((x) => x.id === r.projectId)!;
    const c = r.c;
    const at = new Date().toISOString();
    const log: TodoLogEntry[] = [];
    if (c.note) log.push({ at, text: c.note });
    const origin = [r.item.source ? `Angelegt von ${r.item.source}` : '', r.item.quelle ? `Quelle: ${r.item.quelle}` : ''].filter(Boolean).join(' · ');
    if (origin) log.push({ at, text: origin });
    return {
      id: 't' + Date.now() + '-' + n,
      title: c.title,
      category: isCategory(p.category) ? p.category : 'projekt',
      projectId: p.id,
      plannedMin: c.plannedMin ?? 30,
      urgency: c.dueDate ? urgencyForDue(c.dueDate, today) : c.urgency !== null ? c.urgency : 4,
      importance: c.importance ?? 2,
      drawing: null,
      photo: null,
      zug: false,
      archived: false,
      checklist: c.activities.map((a) => ({ text: a, done: false })),
      log,
      dueDate: c.dueDate,
      goal: c.goal,
      deliverable: c.deliverable,
      customer: c.customer,
    };
  }

  function take(list: typeof rows) {
    if (list.length === 0 || list.some((r) => !r.projectId)) return;
    onTake(list.map((r, n) => ({ inboxId: r.item.id, todo: toTodo(r, n) })), markToday);
    setTaken((t) => t + list.length);
  }

  function addPasted() {
    try {
      const res = parseImport(text, IMPORT_LABELS);
      const now = new Date().toISOString();
      onAdd(
        res.tasks.map((c) => ({
          id: crypto.randomUUID(),
          source: 'JSON',
          quelle: res.source,
          payload: candidateToPayload(c, IMPORT_LABELS),
          createdAt: now,
        })),
      );
      setText('');
      setError(null);
      setPasteOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Der Text konnte nicht gelesen werden.');
    }
  }

  const missing = rows.some((r) => !r.projectId);
  const smallLabel = (txt: string) => (
    <div style={{ fontSize: 10, letterSpacing: '.12em', textTransform: 'uppercase', color: C.greyFooter, fontWeight: 700, margin: '10px 0 5px' }}>{txt}</div>
  );
  const meta: CSSProperties = { fontSize: 10, fontWeight: 700, padding: '2px 6px', background: C.lt2, color: '#5E7184' };
  const warn: CSSProperties = { ...meta, background: '#FDEBDD', color: '#A4521A' };
  const srcBadge: CSSProperties = { fontSize: 9, fontWeight: 700, background: '#5B4BD6', color: C.lt1, padding: '1px 5px', marginLeft: 6, verticalAlign: 'middle', whiteSpace: 'nowrap' };

  return (
    <section style={{ padding: '18px 20px 36px' }}>
      <div style={{ marginBottom: 14 }}>
        <div style={{ fontSize: 11, letterSpacing: '.14em', textTransform: 'uppercase', color: C.greyFooter, fontWeight: 700 }}>AI-Import</div>
        <div style={{ fontSize: 13, color: C.greyFooter, marginTop: 3 }}>Vorgeschlagene Aufgaben prüfen und übernehmen</div>
      </div>

      {taken > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, background: '#2E8B3D', color: C.lt1, padding: '8px 10px', fontSize: 13, fontWeight: 700, marginBottom: 10 }}>
          <span style={{ flex: '1 1 auto' }}>✓ {taken} Aufgabe{taken === 1 ? '' : 'n'} übernommen</span>
          <button type="button" onClick={() => setTaken(0)} aria-label="Hinweis schließen" style={{ background: 'transparent', color: C.lt1, fontSize: 14 }}>✕</button>
        </div>
      )}

      {rows.length === 0 ? (
        <div style={{ fontSize: 13, color: C.muted, padding: '6px 0 4px' }}>Keine neuen Aufgaben. Vorschläge von meinGPT erscheinen hier automatisch.</div>
      ) : (
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, color: C.dk1, marginBottom: 10 }}>
          <input type="checkbox" checked={markToday} onChange={(e) => setMarkToday(e.target.checked)} style={{ width: 18, height: 18 }} />
          ☀ Übernommene Aufgaben auch für heute vormerken
        </label>
      )}

      {rows.map((r) => {
        const c = r.c;
        const id = r.item.id;
        const effUrgency = c.dueDate ? urgencyForDue(c.dueDate, today) : c.urgency ?? 4;
        const effImportance = c.importance ?? 2;
        const proj = r.projectId ? projects.find((p) => p.id === r.projectId)?.name : null;
        const tags = [c.plannedMin ? `${c.plannedMin} min` : null, c.customer ? `Kunde: ${c.customer}` : null, c.activities.length ? `${c.activities.length} Aktivitäten` : null].filter((x): x is string => !!x);
        return (
          <div key={id} style={{ border: '1px solid #D5DBDF', background: C.lt1, padding: '9px 10px', marginBottom: 8 }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: C.dk1, overflowWrap: 'anywhere' }}>
              {c.title}
              {r.item.source && <span style={srcBadge}>{r.item.source}</span>}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 5 }}>
              {!r.unmatched && proj && <span style={meta}>{proj}</span>}
              {tags.map((t) => (
                <span key={t} style={meta}>{t}</span>
              ))}
              {r.item.quelle && <span style={meta}>{r.item.quelle}</span>}
              {r.duplicate && <span style={warn}>gibt es schon</span>}
              {r.unmatched && !r.projectId && <span style={warn}>{c.projectName ? `Projekt „${c.projectName}“ unbekannt` : 'Projekt fehlt'}</span>}
            </div>
            {c.note && <div style={{ fontSize: 12, color: '#5E7184', marginTop: 5, overflowWrap: 'anywhere' }}>{c.note}</div>}
            {r.unmatched && (
              <select
                value={r.projectId ?? ''}
                onChange={(e) => edit(id, { projectId: e.target.value || null })}
                aria-label={`Projekt für ${c.title}`}
                style={{ width: '100%', marginTop: 6, border: '1px solid ' + (r.projectId ? '#D5DBDF' : '#E8772E'), background: r.projectId ? C.lt2 : '#FFF7F0', padding: 6, fontSize: 14, color: C.dk1 }}
              >
                <option value="">— Projekt wählen —</option>
                {TASK_CATEGORIES.map((cat) => {
                  const ps = active.filter((p) => p.category === cat);
                  return ps.length ? (
                    <optgroup key={cat} label={CATEGORY_LABELS[cat]}>
                      {ps.map((p) => (
                        <option key={p.id} value={p.id}>{p.name}</option>
                      ))}
                    </optgroup>
                  ) : null;
                })}
              </select>
            )}

            {smallLabel('Fällig am')}
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <input
                type="date"
                value={c.dueDate ?? ''}
                onChange={(e) => edit(id, { dueDate: e.target.value || null })}
                aria-label={`Fällig am für ${c.title}`}
                style={{ flex: '1 1 auto', minWidth: 0, border: '1px solid #D5DBDF', padding: '7px 8px', fontSize: 16, color: C.dk1, background: C.lt2, fontFamily: 'inherit' }}
              />
              {c.dueDate && (
                <button type="button" onClick={() => edit(id, { dueDate: null })} style={{ flex: '0 0 auto', padding: '7px 8px', background: 'transparent', color: C.critical, fontSize: 12, fontWeight: 700 }}>Entfernen</button>
              )}
            </div>
            {smallLabel('Fristigkeit')}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, opacity: c.dueDate ? 0.55 : 1, pointerEvents: c.dueDate ? 'none' : undefined }}>
              {URGENCY_ORDER.map((v) => (
                <TaskPill key={v} text={URGENCY_LABELS[v]} on={effUrgency === v} onClick={() => edit(id, { urgency: v })} />
              ))}
            </div>
            {c.dueDate && <div style={{ fontSize: 11, color: C.muted, marginTop: 4 }}>Wird aus dem Fälligkeitsdatum berechnet.</div>}
            {smallLabel('Wichtigkeit')}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
              {IMPORTANCE_LABELS.map((w, k) => (
                <TaskPill key={w} text={w} on={effImportance === k} onClick={() => edit(id, { importance: k })} />
              ))}
            </div>

            <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
              <button
                type="button"
                onClick={() => take([r])}
                disabled={!r.projectId}
                title={r.projectId ? 'In „Tasks“ übernehmen' : 'Bitte zuerst ein Projekt wählen'}
                style={{ flex: 1, padding: '7px 6px', fontSize: 12, fontWeight: 700, border: '1px solid ' + (r.projectId ? '#2E8B3D' : '#C7CFD4'), background: r.projectId ? '#2E8B3D' : '#C7CFD4', color: C.lt1, cursor: r.projectId ? 'pointer' : 'not-allowed' }}
              >
                ✓ Übernehmen
              </button>
              <button type="button" onClick={() => setRejectId(id)} style={{ flex: 1, padding: '7px 6px', fontSize: 12, fontWeight: 700, border: '1px solid ' + C.critical, background: C.lt1, color: C.critical }}>
                ✕ Ablehnen
              </button>
            </div>
            {rejectId === id && (
              <div style={{ marginTop: 8, padding: '10px 11px', background: '#FBE9F0', border: '1px solid ' + C.critical }}>
                <div style={{ fontSize: 13, color: C.dk1, marginBottom: 8 }}>Vorschlag verwerfen? Er wird nicht übernommen.</div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" onClick={() => setRejectId(null)} style={{ flex: 1, padding: 9, background: C.lt2, color: C.dk1, fontSize: 13, fontWeight: 700 }}>Abbrechen</button>
                  <button type="button" onClick={() => { setRejectId(null); onReject(id); }} style={{ flex: 1, padding: 9, background: C.critical, color: C.lt1, fontSize: 13, fontWeight: 700 }}>Verwerfen</button>
                </div>
              </div>
            )}
          </div>
        );
      })}

      {rows.length > 1 && (
        <>
          {missing && <div style={{ fontSize: 12, color: C.critical, fontWeight: 700, marginTop: 4 }}>Für „Alle übernehmen“ braucht jede Aufgabe ein Projekt.</div>}
          <button
            type="button"
            onClick={() => take(rows)}
            disabled={missing}
            style={{ width: '100%', marginTop: 8, padding: 13, background: missing ? '#C7CFD4' : C.accent1, color: C.lt1, fontSize: 14, fontWeight: 700 }}
          >
            Alle {rows.length} übernehmen
          </button>
        </>
      )}

      {broken.length > 0 && (
        <div style={{ fontSize: 12, color: '#5E7184', marginTop: 10 }}>
          {broken.length} Vorschlag{broken.length === 1 ? '' : 'e'} ohne Titel.{' '}
          <button type="button" onClick={() => broken.forEach((b) => onReject(b.id))} style={{ background: 'transparent', color: C.critical, fontSize: 12, fontWeight: 700, padding: 0 }}>Verwerfen</button>
        </div>
      )}

      <div style={{ border: '1px solid #EAEDEF', padding: '10px 12px', marginTop: 18 }}>
        <button type="button" onClick={() => setPasteOpen(!pasteOpen)} aria-expanded={pasteOpen} style={{ background: 'transparent', color: C.accent1, fontSize: 13, fontWeight: 700, padding: 0 }}>
          {pasteOpen ? '▾' : '▸'} JSON einfügen
        </button>
        {pasteOpen && (
          <>
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Aufgaben-Import aus meinGPT hier einfügen …"
              aria-label="Aufgaben-JSON"
              style={{ width: '100%', height: 130, marginTop: 8, border: '1px solid #D5DBDF', background: C.lt2, padding: 10, fontSize: 13, fontFamily: 'ui-monospace, monospace', resize: 'none', outline: 'none' }}
            />
            {error && <div style={{ fontSize: 12, color: C.critical, fontWeight: 700, marginTop: 6 }}>{error}</div>}
            <button
              type="button"
              onClick={addPasted}
              disabled={text.trim() === ''}
              style={{ width: '100%', marginTop: 8, padding: 11, background: text.trim() === '' ? '#C7CFD4' : C.accent1, color: C.lt1, fontSize: 13, fontWeight: 700 }}
            >
              Prüfen und oben einreihen
            </button>
          </>
        )}
      </div>
    </section>
  );
}

/* ======================= TASK EDITOR ======================= */
function TodoSheet(props: {
  initial: Todo | null;
  /** preselected Fristigkeit/Wichtigkeit for a new task (matrix field) */
  preset?: { urgency: number; importance: number } | null;
  projects: Project[];
  onSave: (t: Todo) => void;
  onDelete?: () => void;
  /** Persist a confirmed log entry immediately (already-saved tasks only), so
   *  it survives even if the sheet is closed without "Speichern". */
  onAddLog?: (todoId: string, entry: TodoLogEntry) => void;
  /** Persist a log-entry deletion immediately (already-saved tasks only). */
  onDeleteLog?: (todoId: string, entry: TodoLogEntry) => void;
  /** save and put the task in focus (existing tasks only) */
  onFocus?: (t: Todo) => void;
  /** the task is already in focus */
  isFocused?: boolean;
  onClose: () => void;
}) {
  const { initial, preset, projects, onSave, onDelete, onAddLog, onDeleteLog, onFocus, isFocused, onClose } = props;
  const [title, setTitle] = useState(initial?.title ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [projectId, setProjectId] = useState<string | null>(initial?.projectId ?? null);
  const [plannedMin, setPlannedMin] = useState(initial?.plannedMin ?? 30);
  const [urgency, setUrgency] = useState(initial?.urgency ?? preset?.urgency ?? 2);
  const [importance, setImportance] = useState(initial?.importance ?? preset?.importance ?? 2);
  const [dueDate, setDueDate] = useState<string>(initial?.dueDate ?? '');
  const today = localISODate();
  const [zug, setZug] = useState<boolean>(initial?.zug ?? false);
  const [photo, setPhoto] = useState<string | null>(initial?.photo ?? null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoZoom, setPhotoZoom] = useState(false);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const [log, setLog] = useState<TodoLogEntry[]>(initial?.log ? initial.log.map((e) => ({ ...e })) : []);
  const [logText, setLogText] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  /** Confirm the typed log entry: prepend it (newest first), clear the input
   *  for the next entry and persist it right away for already-saved tasks. */
  function addLog() {
    const text = logText.trim();
    if (!text) return;
    const entry: TodoLogEntry = { at: new Date().toISOString(), text };
    setLog((l) => [entry, ...l]);
    setLogText('');
    if (initial && onAddLog) onAddLog(initial.id, entry);
  }
  /** Remove a log entry; persisted right away for already-saved tasks. */
  function deleteLog(i: number) {
    const entry = log[i];
    if (!entry) return;
    setLog((l) => l.filter((_, idx) => idx !== i));
    if (initial && onDeleteLog) onDeleteLog(initial.id, entry);
  }

  async function onPickPhoto(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow re-selecting the same file
    if (!file) return;
    setPhotoBusy(true);
    try {
      setPhoto(await compressPhoto(file));
    } catch {
      // keep the previous photo if decoding fails
    } finally {
      setPhotoBusy(false);
    }
  }

  // The category is fully determined by the (now mandatory) project.
  const selProject = projectId ? projects.find((p) => p.id === projectId) ?? null : null;
  const effectiveCategory: TodoCategory = selProject && isCategory(selProject.category) ? selProject.category : safeCategory(initial?.category);

  // a project and a title are required to save
  const canSave = !!selProject && title.trim().length > 0;

  function current(): Todo {
    return {
      id: initial?.id ?? 't' + Date.now(),
      title: title.trim(),
      category: effectiveCategory,
      projectId,
      plannedMin,
      // with a due date the urgency follows from it (kept current daily in App)
      urgency: dueDate ? urgencyForDue(dueDate, today) : urgency,
      importance,
      drawing: initial?.drawing ?? null,
      photo,
      zug,
      archived: initial?.archived ?? false,
      // sub-activities are no longer captured here – existing ones pass through
      checklist: initial?.checklist ?? [],
      // Fokus fields are edited in the Fokus tab – pass them through unchanged
      goal: initial?.goal ?? '',
      deliverable: initial?.deliverable ?? '',
      customer: initial?.customer ?? '',
      focusedAt: initial?.focusedAt ?? null,
      description: description.trim(),
      log,
      // Ziele 2026 were removed from the UI – a stored assignment passes through
      initiativeId: initial?.initiativeId ?? null,
      todayDay: initial?.todayDay ?? null,
      todaySort: initial?.todaySort ?? null,
      dueDate: dueDate || null,
      // a changed due date may be auto-added to Heute again
      dueAddedOn: dueDate && dueDate === (initial?.dueDate ?? '') ? initial?.dueAddedOn ?? null : null,
    };
  }
  function save() {
    if (!canSave) return;
    onSave(current());
  }

  const label = (txt: string) => (
    <div style={{ fontSize: 11, letterSpacing: '.12em', textTransform: 'uppercase', color: C.greyFooter, fontWeight: 700, margin: '16px 0 8px' }}>{txt}</div>
  );

  return (
    <div onClick={onClose} style={{ position: 'absolute', inset: 0, background: 'rgba(14,23,33,.4)', zIndex: 30, display: 'flex', alignItems: 'flex-end', animation: 'tkFade .18s ease' }}>
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxHeight: '92vh',
          overflowY: 'auto',
          background: C.lt1,
          animation: 'tkRise .26s cubic-bezier(.16,.84,.44,1)',
          boxShadow: '0 -8px 30px rgba(14,23,33,.2)',
          // prevent iOS word-selection / callout from neighbouring labels while sketching
          userSelect: 'none',
          WebkitUserSelect: 'none',
          WebkitTouchCallout: 'none',
        }}
      >
        <div style={{ background: C.accent1, padding: '14px 20px 16px' }}>
          <div style={{ width: 38, height: 4, background: 'rgba(255,255,255,.45)', margin: '0 auto 14px' }} />
          <div style={{ fontSize: 20, fontWeight: 700, color: C.lt1 }}>{initial ? 'Aufgabe bearbeiten' : 'Neue Aufgabe'}</div>
        </div>
        <div style={{ padding: '4px 20px 24px' }}>
          {label('Projekt')}
          <select
            value={projectId ?? ''}
            onChange={(e) => setProjectId(e.target.value || null)}
            style={{ width: '100%', border: '1px solid ' + (selProject ? '#D5DBDF' : C.critical), padding: '11px 12px', fontSize: 14, color: C.dk1, background: C.lt2, outline: 'none' }}
          >
            <option value="">— Projekt wählen —</option>
            {(['projekt', 'akquise', 'intern'] as TodoCategory[]).map((cat) => {
              const ps = projects.filter((p) => p.category === cat && !p.archived).sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name, 'de'));
              if (ps.length === 0) return null;
              return (
                <optgroup key={cat} label={CATEGORY_LABELS[cat]}>
                  {ps.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </optgroup>
              );
            })}
            {selProject && selProject.archived && (
              <optgroup label="Entfernt">
                <option value={selProject.id}>{selProject.name} (entfernt)</option>
              </optgroup>
            )}
          </select>
          {!selProject && (
            <div style={{ fontSize: 11, color: C.critical, marginTop: 6 }}>Pflichtfeld – die Aufgabe wird der Kategorie des Projekts zugeordnet.</div>
          )}

          {label('Aufgabe')}
          <textarea value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Was ist zu tun?" rows={1} style={{ width: '100%', height: 44, resize: 'none', border: '1px solid #D5DBDF', padding: '10px 12px', fontSize: 15, lineHeight: 1.4, color: C.dk1, outline: 'none', background: C.lt2, userSelect: 'text', WebkitUserSelect: 'text' }} />

          {label('Beschreibung / Details')}
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Weitere Informationen zur Aufgabe …" style={{ width: '100%', height: 110, resize: 'vertical', border: '1px solid #D5DBDF', padding: '10px 12px', fontSize: 15, lineHeight: 1.4, color: C.dk1, outline: 'none', background: C.lt2, userSelect: 'text', WebkitUserSelect: 'text' }} />

          {label('Log')}
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              type="text"
              value={logText}
              onChange={(e) => setLogText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') addLog(); }}
              placeholder="Was wurde gemacht?"
              style={{ flex: '1 1 auto', minWidth: 0, border: '1px solid #D5DBDF', padding: '8px 10px', fontSize: 14, color: C.dk1, background: C.lt2, outline: 'none', userSelect: 'text', WebkitUserSelect: 'text' }}
            />
            <button
              type="button"
              onClick={addLog}
              disabled={logText.trim() === ''}
              style={{ flex: '0 0 auto', padding: '8px 14px', background: logText.trim() === '' ? '#C7CFD4' : C.accent1, color: C.lt1, fontSize: 12, fontWeight: 700, cursor: logText.trim() === '' ? 'not-allowed' : 'pointer' }}
            >
              OK
            </button>
          </div>
          {log.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 10 }}>
              {log.map((e, i) => (
                <div key={i} style={{ display: 'flex', alignItems: 'baseline', gap: 8, fontSize: 13, lineHeight: 1.4 }}>
                  <span style={{ flex: '0 0 auto', color: C.muted, fontSize: 11, fontVariantNumeric: 'tabular-nums' }}>{fmtLogTime(e.at)}</span>
                  <span style={{ flex: '1 1 auto', color: C.dk1, overflowWrap: 'anywhere' }}>{e.text}</span>
                  <button
                    type="button"
                    onClick={() => deleteLog(i)}
                    title="Log-Eintrag löschen"
                    aria-label="Log-Eintrag löschen"
                    style={{ flex: '0 0 auto', alignSelf: 'center', width: 24, height: 24, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: 'transparent', color: C.critical, fontSize: 13, fontWeight: 700, cursor: 'pointer' }}
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}

          {label('Geplante Dauer (Minuten)')}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {DURATION_OPTIONS.map((m) => (
              <TaskPill key={m} text={String(m)} on={plannedMin === m} onClick={() => setPlannedMin(m)} />
            ))}
          </div>

          {label('Fällig am (optional)')}
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              aria-label="Fällig am"
              style={{ flex: '1 1 auto', minWidth: 0, border: '1px solid #D5DBDF', padding: '9px 10px', fontSize: 16, color: C.dk1, background: C.lt2, outline: 'none', fontFamily: 'inherit', userSelect: 'text', WebkitUserSelect: 'text' }}
            />
            {dueDate && (
              <button type="button" onClick={() => setDueDate('')} style={{ flex: '0 0 auto', padding: '9px 12px', background: 'transparent', color: C.critical, fontSize: 12, fontWeight: 700 }}>
                Entfernen
              </button>
            )}
          </div>
          {dueDate && <DueBadge due={dueDate} today={today} />}

          {label('Fristigkeit')}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, opacity: dueDate ? 0.55 : 1, pointerEvents: dueDate ? 'none' : undefined }}>
            {URGENCY_ORDER.map((v) => (
              <TaskPill key={v} text={URGENCY_LABELS[v]} on={(dueDate ? urgencyForDue(dueDate, today) : urgency) === v} onClick={() => setUrgency(v)} />
            ))}
          </div>
          {dueDate && <div style={{ fontSize: 11, color: C.muted, marginTop: 6 }}>Wird aus dem Fälligkeitsdatum berechnet und täglich angepasst.</div>}

          {label('Wichtigkeit')}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {IMPORTANCE_LABELS.map((w, i) => (
              <TaskPill key={w} text={w} on={importance === i} onClick={() => setImportance(i)} />
            ))}
          </div>

          {label('Kontext')}
          <button
            type="button"
            onClick={() => setZug(!zug)}
            style={{
              padding: '8px 14px',
              fontSize: 12,
              fontWeight: 700,
              border: '1px solid ' + (zug ? '#19B3C6' : '#D5DBDF'),
              background: zug ? '#19B3C6' : C.lt1,
              color: zug ? '#FFFFFF' : '#5E7184',
              cursor: 'pointer',
            }}
          >
            {zug ? '✓ ' : ''}Im Zug erledigbar
          </button>

          {label('Foto')}
          <input ref={photoInputRef} type="file" accept="image/*" capture="environment" onChange={onPickPhoto} style={{ display: 'none' }} />
          {photo ? (
            <div>
              <img
                src={photo}
                alt="Foto zur Aufgabe"
                onClick={() => setPhotoZoom(true)}
                style={{ display: 'block', maxWidth: '100%', maxHeight: 180, objectFit: 'contain', objectPosition: 'left', border: '1px solid #E1E5E8', cursor: 'zoom-in' }}
              />
              <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                <button type="button" onClick={() => photoInputRef.current?.click()} disabled={photoBusy} style={{ padding: '7px 12px', background: C.lt2, color: C.dk1, fontSize: 12, fontWeight: 700 }}>
                  {photoBusy ? 'Verarbeite …' : 'Neu aufnehmen'}
                </button>
                <button type="button" onClick={() => setPhoto(null)} style={{ padding: '7px 12px', background: 'transparent', color: C.critical, fontSize: 12, fontWeight: 700 }}>
                  Foto entfernen
                </button>
              </div>
            </div>
          ) : (
            <button type="button" onClick={() => photoInputRef.current?.click()} disabled={photoBusy} style={{ padding: '8px 14px', fontSize: 12, fontWeight: 700, border: '1px solid #D5DBDF', background: C.lt1, color: '#5E7184', cursor: 'pointer' }}>
              {photoBusy ? 'Verarbeite …' : '📷 Foto aufnehmen'}
            </button>
          )}
          {photoZoom && photo && (
            <div onClick={() => setPhotoZoom(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(14,23,33,.85)', zIndex: 40, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'zoom-out' }}>
              <img src={photo} alt="Foto zur Aufgabe" style={{ maxWidth: '94vw', maxHeight: '94vh', objectFit: 'contain' }} />
            </div>
          )}

          <div style={{ display: 'flex', gap: 10, marginTop: 22 }}>
            <button type="button" onClick={onClose} style={{ flex: 1, padding: 13, background: C.lt2, color: C.dk1, fontSize: 14, fontWeight: 700 }}>Abbrechen</button>
            <button type="button" onClick={save} disabled={!canSave} style={{ flex: 2, padding: 13, background: canSave ? C.accent1 : '#C7CFD4', color: C.lt1, fontSize: 14, fontWeight: 700, cursor: canSave ? 'pointer' : 'not-allowed' }}>Speichern</button>
          </div>
          {initial && onFocus && !isFocused && (
            <button
              type="button"
              onClick={() => { if (canSave) onFocus(current()); }}
              disabled={!canSave}
              style={{ width: '100%', marginTop: 10, padding: 12, background: C.lt1, border: '1px solid ' + FOCUS_COLOR, color: FOCUS_COLOR, fontSize: 13, fontWeight: 700, cursor: canSave ? 'pointer' : 'not-allowed' }}
            >
              ◎ Speichern und in den Fokus nehmen
            </button>
          )}

          {onDelete &&
            (confirmDelete ? (
              <div style={{ marginTop: 12, padding: '12px 13px', background: '#FBE9F0', border: '1px solid ' + C.critical }}>
                <div style={{ fontSize: 13, color: C.dk1, fontWeight: 500, marginBottom: 10 }}>Diese Aufgabe wirklich löschen?</div>
                <div style={{ display: 'flex', gap: 10 }}>
                  <button type="button" onClick={() => setConfirmDelete(false)} style={{ flex: 1, padding: 11, background: C.lt2, color: C.dk1, fontSize: 13, fontWeight: 700 }}>Abbrechen</button>
                  <button type="button" onClick={onDelete} style={{ flex: 1, padding: 11, background: C.critical, color: C.lt1, fontSize: 13, fontWeight: 700 }}>Löschen</button>
                </div>
              </div>
            ) : (
              <button type="button" onClick={() => setConfirmDelete(true)} style={{ width: '100%', marginTop: 10, padding: 11, background: 'transparent', color: C.critical, fontSize: 13, fontWeight: 700 }}>Aufgabe löschen</button>
            ))}
        </div>
      </div>
    </div>
  );
}
