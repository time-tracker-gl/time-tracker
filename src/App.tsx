import { useEffect, useRef, useState, type ChangeEvent, type CSSProperties } from 'react';
import type { ChecklistItem, Gap, GoalPref, Initiative, Priority, Project, ReportPeriod, Segment, Tab, TileLayout, Todo, TodoCategory, TodoLogEntry } from './types';
import { C, PALETTE } from './theme';
import { fmtClock, fmtDur, nowMinutes } from './lib/time';
import { periodRange } from './lib/aggregate';
import { isSupabaseConfigured, supabase } from './lib/supabase';
import { GOALS, GOAL_PILLARS, type Goal, type GoalPillar } from './goals';
import { Login } from './components/Login';
import { SetPassword } from './components/SetPassword';
import {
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

/** Priority of goals/initiatives in the goals tab (order = sort order). */
const PRIORITIES: Priority[] = ['high', 'medium', 'low'];
const PRIORITY_LABELS: Record<Priority, string> = { high: 'High', medium: 'Medium', low: 'Low' };
const PRIORITY_COLORS: Record<Priority, string> = { high: '#C0392B', medium: '#E8772E', low: '#9AA7B0' };
function priorityRank(p: Priority): number {
  return PRIORITIES.indexOf(p);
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
/** Chosen Daily-Tasks display mode (categories vs. one priority list). */
const TASK_LIST_MODE_KEY = 'rpc-zeiterfassung-tasklist-mode-v1';
/** Persists the running focus countdown so it survives reloads / app restarts:
 *  the actually-needed time is measured from this absolute start timestamp. */
const RUN_STORAGE_KEY = 'rpc-zeiterfassung-run-v1';

/** A running focus countdown started from the task list. */
interface RunSession {
  todoId: string;
  /** epoch ms when the countdown was started (basis for the elapsed/actual time) */
  startedAt: number;
}

function loadRun(): RunSession | null {
  try {
    const raw = localStorage.getItem(RUN_STORAGE_KEY);
    if (!raw) return null;
    const r = JSON.parse(raw);
    if (r && typeof r.todoId === 'string' && typeof r.startedAt === 'number') return r;
    return null;
  } catch {
    return null;
  }
}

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
function sinkDone(cl: ChecklistItem[]): ChecklistItem[] {
  return [...cl.filter((c) => !c.done), ...cl.filter((c) => c.done)];
}

/** Compact signature of the persisted data, used to avoid redundant cloud writes. */
function dataSignature(projects: Project[], segments: Segment[], todos: Todo[], initiatives: Initiative[], goalPrefs: GoalPref[]): string {
  return JSON.stringify({
    p: projects.map((p) => [p.id, p.code ?? '', p.name, p.color, p.category, p.sort, p.archived ?? false]),
    s: segments.map((s) => [s.id, s.pid, s.start, s.end, s.activity, s.plannedEnd ?? null, s.checklist ?? [], s.todoId ?? null]),
    t: todos.map((t) => [t.id, t.title, t.category, t.projectId, t.plannedMin, t.actualMin ?? null, t.completedAt ?? null, t.urgency, t.importance, t.drawing, t.photo ?? null, t.zug, t.archived, t.checklist ?? [], t.log ?? [], t.initiativeId ?? null]),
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

  // Running focus countdown (started from the task list with the Play button).
  const [run, setRun] = useState<RunSession | null>(loadRun);
  // Daily-Tasks editor sheet: null = closed, 'new' = create, Todo = edit.
  const [todoSheet, setTodoSheet] = useState<Todo | 'new' | null>(null);
  // preselected initiative for a new task created from the goals tab
  const [newTodoIni, setNewTodoIni] = useState<string | null>(null);
  // Initiative editor sheet (goals tab): null = closed, initiative null = create.
  const [iniSheet, setIniSheet] = useState<{ goalId: string; initiative: Initiative | null } | null>(null);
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
    const onFocus = () => reloadRef.current();
    const onVisible = () => { if (document.visibilityState === 'visible') reloadRef.current(); };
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

  // persist the running focus countdown (so it survives reloads)
  useEffect(() => {
    try {
      if (run) localStorage.setItem(RUN_STORAGE_KEY, JSON.stringify(run));
      else localStorage.removeItem(RUN_STORAGE_KEY);
    } catch {
      /* ignore quota / privacy-mode errors */
    }
  }, [run]);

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
    setState((s) => ({ todos: s.todos.map((t) => (t.id === id ? { ...t, archived: true, completedAt: localISODate() } : t)) }));
  }

  // ---------- initiatives (Ziele 2026) ----------
  function saveInitiative(goalId: string, existing: Initiative | null, name: string, description: string, priority: Priority) {
    setState((s) => {
      if (existing) {
        return { initiatives: s.initiatives.map((i) => (i.id === existing.id ? { ...i, name, description, priority } : i)) };
      }
      const inGoal = s.initiatives.filter((i) => i.goalId === goalId && !i.archived);
      const sort = inGoal.length ? Math.max(...inGoal.map((i) => i.sort)) + 1 : 0;
      return { initiatives: s.initiatives.concat([{ id: 'i' + Date.now(), goalId, name, description, priority, sort, archived: false }]) };
    });
    setIniSheet(null);
  }
  /** Set the priority of one of the fixed 2026 goals (per-user setting). */
  function setGoalPriority(goalId: string, priority: Priority) {
    setState((s) => {
      const exists = s.goalPrefs.some((g) => g.goalId === goalId);
      return {
        goalPrefs: exists
          ? s.goalPrefs.map((g) => (g.goalId === goalId ? { ...g, priority } : g))
          : s.goalPrefs.concat([{ goalId, priority }]),
      };
    });
  }
  /** Soft-delete an initiative: hidden from the goals view & assignment, but
   *  kept so tasks that reference it stay visible ("(entfernt)"). */
  function deleteInitiative(id: string) {
    setState((s) => ({ initiatives: s.initiatives.map((i) => (i.id === id ? { ...i, archived: true } : i)) }));
    setIniSheet(null);
  }

  // ---------- focus countdown (started from the task list) ----------
  /** Start the focus countdown for a task: shows the planned time counting down. */
  function startCountdown(todo: Todo) {
    setRun({ todoId: todo.id, startedAt: Date.now() });
  }
  /** "Schließen": stop the countdown without completing the task (no time recorded). */
  function cancelCountdown() {
    setRun(null);
  }
  /** "Erledigt" from the countdown: record the actually needed time and archive
   *  the task, so planned vs. actual is documented for better future estimates. */
  function finishCountdown() {
    if (!run) return;
    const actualMin = Math.max(1, Math.round((Date.now() - run.startedAt) / 60000));
    const id = run.todoId;
    setState((s) => ({
      todos: s.todos.map((t) => (t.id === id ? { ...t, archived: true, actualMin, completedAt: localISODate() } : t)),
    }));
    setRun(null);
  }
  /** Toggle a sub-activity of the task currently shown in the countdown. */
  function toggleRunChecklistItem(i: number) {
    if (!run) return;
    const id = run.todoId;
    setState((s) => ({
      todos: s.todos.map((t) =>
        t.id === id ? { ...t, checklist: sinkDone((t.checklist ?? []).map((c, idx) => (idx === i ? { ...c, done: !c.done } : c))) } : t,
      ),
    }));
  }

  // ---------- derived ----------
  const s = state;
  const isReport = s.tab === 'report';
  const isTasks = s.tab === 'tasks';
  const isAdmin = s.tab === 'admin';
  // the pillar whose goals tab is active (null when a non-pillar tab is shown)
  const activePillar = GOAL_PILLARS.find((p) => s.tab === 'pillar-' + p.id) ?? null;
  const today = new Date();
  const dateText = today.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'long' });
  const clockText = fmtClock(vNow);

  // The task whose focus countdown is currently running (if any).
  const runTodo = run ? s.todos.find((t) => t.id === run.todoId && !t.archived) ?? null : null;
  // drop a stale countdown whose task was deleted/archived elsewhere
  useEffect(() => {
    if (run && !runTodo) setRun(null);
  }, [run, runTodo]);

  // shared between the Daily-Tasks and the goals tab
  const countdownNode =
    run && runTodo ? (
      <CountdownPanel
        todo={runTodo}
        startedAt={run.startedAt}
        onToggleItem={toggleRunChecklistItem}
        onDone={finishCountdown}
        onClose={cancelCountdown}
      />
    ) : null;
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

          {isTasks && (
            <DailyTasksView
              state={s}
              countdown={countdownNode}
              runningId={run?.todoId ?? null}
              onAdd={() => {
                setNewTodoIni(null);
                setTodoSheet('new');
              }}
              onEdit={(t) => setTodoSheet(t)}
              onStart={startCountdown}
              onComplete={requestComplete}
            />
          )}

          {activePillar && (
            <GoalsView
              pillar={activePillar}
              state={s}
              countdown={countdownNode}
              runningId={run?.todoId ?? null}
              onAddInitiative={(goalId) => setIniSheet({ goalId, initiative: null })}
              onEditInitiative={(ini) => setIniSheet({ goalId: ini.goalId, initiative: ini })}
              onAddTask={(iniId) => {
                setNewTodoIni(iniId);
                setTodoSheet('new');
              }}
              onEdit={(t) => setTodoSheet(t)}
              onStart={startCountdown}
              onComplete={requestComplete}
              onSetGoalPriority={setGoalPriority}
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
        <BottomNav tab={s.tab} onSelect={(t) => setState({ tab: t })} />

        {/* Daily-Task editor */}
        {todoSheet && (
          <TodoSheet
            key={todoSheet === 'new' ? 'new:' + (newTodoIni ?? '') : todoSheet.id}
            initial={todoSheet === 'new' ? null : todoSheet}
            projects={s.projects}
            initiatives={s.initiatives}
            presetInitiativeId={newTodoIni}
            onSave={saveTodo}
            onDelete={todoSheet === 'new' ? undefined : () => deleteTodo(todoSheet.id)}
            onAddLog={addTodoLog}
            onDeleteLog={deleteTodoLog}
            onClose={() => setTodoSheet(null)}
          />
        )}

        {/* Initiative editor (goals tab) */}
        {iniSheet && (
          <InitiativeSheet
            key={iniSheet.initiative?.id ?? 'new-' + iniSheet.goalId}
            goalName={GOALS.find((g) => g.id === iniSheet.goalId)?.name ?? ''}
            initial={iniSheet.initiative}
            onSave={(name, description, priority) => saveInitiative(iniSheet.goalId, iniSheet.initiative, name, description, priority)}
            onDelete={iniSheet.initiative ? () => deleteInitiative(iniSheet.initiative!.id) : undefined}
            onClose={() => setIniSheet(null)}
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
function BottomNav({ tab, onSelect }: { tab: Tab; onSelect: (t: Tab) => void }) {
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
  // one icon per pillar (shown without a text label, in the pillar colour)
  const chart = (
    <svg width={19} height={19} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" style={{ display: 'block' }}>
      <path d="M3 21h18M7 21V10M12 21V4M17 21v-7" />
    </svg>
  );
  const people = (
    <svg width={19} height={19} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" style={{ display: 'block' }}>
      <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  );
  const heart = (
    <svg width={19} height={19} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" style={{ display: 'block' }}>
      <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
    </svg>
  );
  const gear = (
    <svg width={19} height={19} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" style={{ display: 'block' }}>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  );
  const pillarIcons: Record<string, React.ReactNode> = {
    'financial-growth': chart,
    'employee-centricity': people,
    'client-centricity': heart,
    'operational-excellence': gear,
  };
  // [tab, label ('' = icon only), icon, accent colour (null = default blue)]
  const items: [Tab, string, React.ReactNode, string | null][] = [
    ['tasks', 'Daily Tasks', checklist, null],
    ...GOAL_PILLARS.map((p): [Tab, string, React.ReactNode, string | null] => [('pillar-' + p.id) as Tab, '', pillarIcons[p.id], p.color]),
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
            {label !== '' && <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: '.02em', whiteSpace: 'nowrap' }}>{label}</span>}
          </button>
        );
      })}
    </nav>
  );
}

/* ======================= FOCUS COUNTDOWN ======================= */
/** Format a (possibly negative) number of seconds as M:SS / H:MM:SS. */
function fmtCountdown(totalSec: number): string {
  const sign = totalSec < 0 ? '+' : '';
  const sec = Math.abs(totalSec);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const ss = sec % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  return sign + (h > 0 ? `${h}:${mm}:${String(ss).padStart(2, '0')}` : `${mm}:${String(ss).padStart(2, '0')}`);
}

/** The focus-countdown panel shown above the task list while a task runs:
 *  planned time counting down (into overtime when overrun), the task and its
 *  sub-activities, plus "Erledigt" / "Schließen". */
function CountdownPanel(props: {
  todo: Todo;
  startedAt: number;
  onToggleItem: (i: number) => void;
  onDone: () => void;
  onClose: () => void;
}) {
  const { todo, startedAt, onToggleItem, onDone, onClose } = props;
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, []);

  const elapsedSec = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  const remainingSec = todo.plannedMin * 60 - elapsedSec;
  const overtime = remainingSec < 0;
  const timeColor = overtime ? C.critical : C.accent1;
  const items = todo.checklist ?? [];

  return (
    <div style={{ border: '1px solid ' + timeColor, borderLeft: '4px solid ' + timeColor, background: C.lt2, padding: '14px 16px', marginBottom: 18 }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 14 }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 10, letterSpacing: '.14em', textTransform: 'uppercase', color: timeColor, fontWeight: 700 }}>
            {overtime ? 'Überzeit' : 'Fokus läuft'}
          </div>
          <div style={{ fontSize: 16, fontWeight: 700, color: C.dk1, marginTop: 4, wordBreak: 'break-word' }}>
            {todo.title.trim() === '' ? '(ohne Titel)' : todo.title}
          </div>
          <div style={{ fontSize: 11, color: C.greyFooter, marginTop: 3 }}>
            {CATEGORY_LABELS[todo.category]} &nbsp;·&nbsp; geplant {fmtDur(todo.plannedMin)} h
          </div>
        </div>
        <div style={{ textAlign: 'right', flex: '0 0 auto' }}>
          <div style={{ fontSize: 38, fontWeight: 300, color: timeColor, fontVariantNumeric: 'tabular-nums', lineHeight: 1 }}>
            {fmtCountdown(remainingSec)}
          </div>
          <div style={{ fontSize: 10, letterSpacing: '.12em', textTransform: 'uppercase', color: C.greyFooter }}>
            {overtime ? 'über Plan' : 'verbleibend'}
          </div>
        </div>
      </div>

      {items.some((c) => c.text.trim() !== '') && (
        <div style={{ marginTop: 12, borderTop: '1px solid #E1E5E8', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
          {items.map((it, i) =>
            it.text.trim() === '' ? null : (
              <label key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input type="checkbox" checked={it.done} onChange={() => onToggleItem(i)} style={{ width: 18, height: 18, flex: '0 0 auto' }} />
                <span style={{ fontSize: 14, color: it.done ? C.muted : C.dk1, textDecoration: it.done ? 'line-through' : 'none', wordBreak: 'break-word' }}>{it.text}</span>
              </label>
            ),
          )}
        </div>
      )}

      <div style={{ display: 'flex', gap: 10, marginTop: 14 }}>
        <button
          type="button"
          onClick={onDone}
          style={{ flex: 2, padding: 12, background: '#2E8B3D', color: C.lt1, fontSize: 14, fontWeight: 700, letterSpacing: '.04em', textTransform: 'uppercase' }}
        >
          Erledigt
        </button>
        <button
          type="button"
          onClick={onClose}
          style={{ flex: 1, padding: 12, background: C.lt1, color: C.dk1, border: '1px solid #D5DBDF', fontSize: 14, fontWeight: 700, letterSpacing: '.04em', textTransform: 'uppercase' }}
        >
          Schließen
        </button>
      </div>
    </div>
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

/** Fixed default order for task lists outside Daily Tasks: 2-minute tasks
 *  pinned on top, then ascending priority (urgency rank + importance), ties by
 *  planned duration. */
function prioCmp(a: Todo, b: Todo): number {
  const pa = a.plannedMin === 2 ? 0 : 1;
  const pb = b.plannedMin === 2 ? 0 : 1;
  if (pa !== pb) return pa - pb;
  const r = urgencyRank(a.urgency) + a.importance - (urgencyRank(b.urgency) + b.importance);
  return r !== 0 ? r : a.plannedMin - b.plannedMin;
}

/** Play button that starts the focus countdown for a task. */
function TaskStartButton({ todo, runningId, onStart }: { todo: Todo; runningId: string | null; onStart: (t: Todo) => void }) {
  const on = runningId === todo.id;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        if (!on) onStart(todo);
      }}
      disabled={on}
      title={on ? 'Countdown läuft' : 'Countdown starten'}
      style={{
        flex: '0 0 auto',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 30,
        height: 30,
        padding: 0,
        border: '1px solid ' + C.accent1,
        background: on ? C.accent1 : C.lt1,
        color: on ? C.lt1 : C.accent1,
        cursor: on ? 'default' : 'pointer',
      }}
    >
      <svg width={15} height={15} viewBox="0 0 24 24" aria-hidden="true">
        <path d="M8 5v14l11-7z" fill="currentColor" />
      </svg>
    </button>
  );
}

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

/** The task table shared by Daily Tasks and the goals tab: title (with project
 *  info, photo/checklist/sketch badges), Dauer/Frist/Wicht/Prio columns and the
 *  start/erledigt actions. With `sort` the column headers are clickable. */
function TaskTable(props: {
  rows: Todo[];
  projects: Project[];
  /** prefix each title's info line with the task's category */
  withCategory: boolean;
  runningId: string | null;
  onEdit: (t: Todo) => void;
  onStart: (t: Todo) => void;
  onComplete: (id: string) => void;
  sort?: { key: TaskSortKey; dir: 'asc' | 'desc'; onClick: (k: TaskSortKey) => void };
}) {
  const { rows, projects, withCategory, runningId, onEdit, onStart, onComplete, sort } = props;

  const startButton = (t: Todo) => <TaskStartButton todo={t} runningId={runningId} onStart={onStart} />;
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
                {startButton(t)}
                {erledigtButton(t)}
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function DailyTasksView(props: {
  state: AppState;
  /** the focus-countdown panel, rendered above the list while a task is running */
  countdown: React.ReactNode;
  /** id of the task whose countdown is currently running (null = none) */
  runningId: string | null;
  onAdd: () => void;
  onEdit: (t: Todo) => void;
  onStart: (t: Todo) => void;
  onComplete: (id: string) => void;
}) {
  const { state: s, countdown, runningId, onAdd, onEdit, onStart, onComplete } = props;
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
      runningId={runningId}
      onEdit={onEdit}
      onStart={onStart}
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
          <div style={{ fontSize: 11, letterSpacing: '.14em', textTransform: 'uppercase', color: C.greyFooter, fontWeight: 700 }}>Daily Tasks</div>
          <div style={{ fontSize: 13, color: C.greyFooter, marginTop: 3 }}>Was möchtest du heute erledigen?</div>
        </div>
        <button type="button" onClick={onAdd} style={{ flex: '0 0 auto', padding: '9px 14px', background: C.accent1, color: C.lt1, fontSize: 12, fontWeight: 700, letterSpacing: '.04em', textTransform: 'uppercase', whiteSpace: 'nowrap' }}>
          + Aufgabe
        </button>
      </div>

      {countdown}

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
                    <TaskStartButton todo={t} runningId={runningId} onStart={onStart} />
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
            Frist/Wichtigkeit: 1 = höchste (Frist 1 = sofort, Wichtigkeit 1 = very high) · Prio = Frist + Wichtigkeit · Spaltenkopf tippen zum Sortieren · Zeile tippen zum Bearbeiten.
          </div>
        </>
      )}
    </section>
  );
}

/* ======================= ZIELE 2026 ======================= */
/** The goals view of ONE pillar – each pillar is its own bottom-nav tab. */
function GoalsView(props: {
  pillar: GoalPillar;
  state: AppState;
  /** the focus-countdown panel, rendered above the goals while a task is running */
  countdown: React.ReactNode;
  runningId: string | null;
  onAddInitiative: (goalId: string) => void;
  onEditInitiative: (ini: Initiative) => void;
  onAddTask: (initiativeId: string) => void;
  onEdit: (t: Todo) => void;
  onStart: (t: Todo) => void;
  onComplete: (id: string) => void;
  onSetGoalPriority: (goalId: string, priority: Priority) => void;
}) {
  const { pillar, state: s, countdown, runningId, onAddInitiative, onEditInitiative, onAddTask, onEdit, onStart, onComplete, onSetGoalPriority } = props;
  // expanded goals (accordion); collapsed by default
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  // show only goals of this priority ('alle' = no filter)
  const [prioFilter, setPrioFilter] = useState<'alle' | Priority>('alle');
  const goalPriority = (goalId: string): Priority => safePriority(s.goalPrefs.find((g) => g.goalId === goalId)?.priority);
  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const tasks = s.todos.filter((t) => !t.archived && t.title.trim() !== '');
  const byInitiative = new Map<string, Todo[]>();
  for (const t of tasks) {
    if (!t.initiativeId) continue;
    const list = byInitiative.get(t.initiativeId);
    if (list) list.push(t);
    else byInitiative.set(t.initiativeId, [t]);
  }
  // completed (archived) tasks per initiative – hidden by default, expandable
  const doneByInitiative = new Map<string, Todo[]>();
  for (const t of s.todos) {
    if (!t.archived || !t.initiativeId) continue;
    const list = doneByInitiative.get(t.initiativeId);
    if (list) list.push(t);
    else doneByInitiative.set(t.initiativeId, [t]);
  }
  const [showDone, setShowDone] = useState<Set<string>>(() => new Set());
  const toggleDone = (id: string) =>
    setShowDone((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  // expanded initiatives; collapsed by default (name, counts & priority stay visible)
  const [expandedInis, setExpandedInis] = useState<Set<string>>(() => new Set());
  const toggleIni = (id: string) =>
    setExpandedInis((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const initiativeBlock = (ini: Initiative, removed: boolean, color: string) => {
    const rows = (byInitiative.get(ini.id) ?? []).slice().sort(prioCmp);
    const done = (doneByInitiative.get(ini.id) ?? [])
      .slice()
      .sort((a, b) => (a.completedAt ?? '') < (b.completedAt ?? '') ? 1 : -1);
    const doneOpen = showDone.has(ini.id);
    const iniOpen = expandedInis.has(ini.id);
    return (
      <div key={ini.id} style={{ marginBottom: iniOpen ? 18 : 10, borderLeft: '3px solid ' + (removed ? '#C7CFD4' : color), paddingLeft: 10 }}>
        <div onClick={() => toggleIni(ini.id)} style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', userSelect: 'none' }}>
          <span style={{ flex: '0 0 auto', fontSize: 10, color: removed ? C.muted : color, fontWeight: 700 }}>{iniOpen ? '▾' : '▸'}</span>
          <div style={{ flex: '1 1 auto', minWidth: 0, fontSize: 12, fontWeight: 700, color: removed ? C.muted : color, wordBreak: 'break-word' }}>
            {ini.name}
            {removed && <span style={{ color: C.muted, fontWeight: 500 }}> (entfernt)</span>}
            <span style={{ color: C.muted, fontWeight: 500 }}> ({rows.length} offen · {done.length} erledigt)</span>
          </div>
          <span
            style={{
              flex: '0 0 auto',
              padding: '2px 6px',
              fontSize: 9,
              fontWeight: 700,
              letterSpacing: '.06em',
              textTransform: 'uppercase',
              color: C.lt1,
              background: removed ? '#C7CFD4' : PRIORITY_COLORS[ini.priority],
            }}
          >
            {PRIORITY_LABELS[ini.priority]}
          </span>
          {!removed && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onEditInitiative(ini);
              }}
              title="Initiative bearbeiten"
              style={moveBtnStyle(C.dk1, C.lt2, false)}
            >
              ✎
            </button>
          )}
        </div>
        {iniOpen && (
          <>
            {ini.description.trim() !== '' && (
              <div style={{ fontSize: 12, color: C.greyFooter, lineHeight: 1.45, marginTop: 3, whiteSpace: 'pre-wrap' }}>{ini.description}</div>
            )}
            <div style={{ marginTop: 8 }}>
              {rows.length === 0 ? (
                <div style={{ fontSize: 12, color: C.muted }}>Keine Aufgaben.</div>
              ) : (
                <TaskTable rows={rows} projects={s.projects} withCategory={true} runningId={runningId} onEdit={onEdit} onStart={onStart} onComplete={onComplete} />
              )}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
              {!removed && (
                <button type="button" onClick={() => onAddTask(ini.id)} style={{ padding: '7px 12px', background: C.lt2, color: C.dk1, fontSize: 12, fontWeight: 700 }}>
                  + Aufgabe
                </button>
              )}
              {done.length > 0 && (
                <button
                  type="button"
                  onClick={() => toggleDone(ini.id)}
                  style={{ padding: '7px 12px', background: 'transparent', border: '1px solid #D5DBDF', color: '#5E7184', fontSize: 12, fontWeight: 700 }}
                >
                  {doneOpen ? 'Erledigte ausblenden' : `Erledigte anzeigen (${done.length})`}
                </button>
              )}
            </div>
            {doneOpen && done.length > 0 && (
              <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
                {done.map((t) => (
                  <div key={t.id} onClick={() => onEdit(t)} style={{ display: 'flex', alignItems: 'baseline', gap: 8, fontSize: 12, color: C.muted, cursor: 'pointer' }}>
                    <span style={{ flex: '0 0 auto', color: '#2E8B3D', fontWeight: 700 }}>✓</span>
                    <span style={{ flex: '1 1 auto', minWidth: 0, textDecoration: 'line-through', wordBreak: 'break-word' }}>
                      {t.title.trim() === '' ? '(ohne Titel)' : t.title}
                    </span>
                    {t.completedAt && (
                      <span style={{ flex: '0 0 auto', fontVariantNumeric: 'tabular-nums' }}>{fmtDayShort(t.completedAt)}</span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    );
  };

  const goalRow = (g: Goal, color: string) => {
    const prio = goalPriority(g.id);
    const inis = s.initiatives
      .filter((i) => i.goalId === g.id && !i.archived)
      .sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority) || a.sort - b.sort || a.name.localeCompare(b.name, 'de'));
    // soft-deleted initiatives keep their tasks visible until they are reassigned
    const removedInis = s.initiatives.filter((i) => i.goalId === g.id && i.archived && (byInitiative.get(i.id)?.length ?? 0) > 0);
    const taskCount = [...inis, ...removedInis].reduce((a, i) => a + (byInitiative.get(i.id)?.length ?? 0), 0);
    const open = expanded.has(g.id);
    return (
      <div key={g.id} style={{ borderBottom: '1px solid #EAEDEF' }}>
        <button
          type="button"
          onClick={() => toggle(g.id)}
          style={{ width: '100%', display: 'flex', alignItems: 'flex-start', gap: 8, padding: '10px 2px', background: 'transparent', textAlign: 'left', cursor: 'pointer' }}
        >
          <span style={{ flex: '0 0 auto', width: 14, fontSize: 11, color, fontWeight: 700, lineHeight: '17px' }}>{open ? '▾' : '▸'}</span>
          <span style={{ flex: '1 1 auto', minWidth: 0 }}>
            <span style={{ display: 'block', fontSize: 15, fontWeight: 700, color: C.dk1, lineHeight: 1.35, wordBreak: 'break-word' }}>{g.name}</span>
            <span style={{ display: 'block', fontSize: 11, color: C.muted, marginTop: 2 }}>
              {inis.length} {inis.length === 1 ? 'Initiative' : 'Initiativen'} · {taskCount} {taskCount === 1 ? 'Aufgabe' : 'Aufgaben'}
            </span>
          </span>
          <span
            role="button"
            title="Priorität ändern (tippen)"
            onClick={(e) => {
              e.stopPropagation();
              onSetGoalPriority(g.id, PRIORITIES[(priorityRank(prio) + 1) % PRIORITIES.length]);
            }}
            style={{
              flex: '0 0 auto',
              padding: '3px 8px',
              fontSize: 10,
              fontWeight: 700,
              letterSpacing: '.06em',
              textTransform: 'uppercase',
              color: C.lt1,
              background: PRIORITY_COLORS[prio],
              cursor: 'pointer',
              userSelect: 'none',
            }}
          >
            {PRIORITY_LABELS[prio]}
          </span>
        </button>
        {open && (
          <div style={{ padding: '2px 0 14px 22px' }}>
            {inis.map((i) => initiativeBlock(i, false, color))}
            {removedInis.map((i) => initiativeBlock(i, true, color))}
            <button
              type="button"
              onClick={() => onAddInitiative(g.id)}
              style={{ padding: '7px 12px', border: '1px solid ' + color, background: C.lt1, color, fontSize: 12, fontWeight: 700 }}
            >
              + Initiative
            </button>
          </div>
        )}
      </div>
    );
  };

  const goals = GOALS.filter((g) => g.pillarId === pillar.id && (prioFilter === 'alle' || goalPriority(g.id) === prioFilter))
    .sort((a, b) => priorityRank(goalPriority(a.id)) - priorityRank(goalPriority(b.id)) || GOALS.indexOf(a) - GOALS.indexOf(b));

  return (
    <section style={{ padding: '18px 20px 36px' }}>
      {/* pillar header as the location indicator (the nav shows icons only) */}
      <div style={{ background: pillar.color, padding: '10px 12px' }}>
        <div style={{ fontSize: 14, letterSpacing: '.1em', textTransform: 'uppercase', color: C.lt1, fontWeight: 700 }}>{pillar.name}</div>
      </div>
      <div style={{ fontSize: 12, color: C.greyFooter, margin: '8px 0 16px' }}>Ziele 2026 – Ziel antippen zum Auf-/Zuklappen.</div>

      {countdown}

      {/* priority filter for the goal list */}
      <div style={{ display: 'flex', border: '1px solid #D5DBDF', background: C.lt2, overflow: 'hidden', marginBottom: 18 }}>
        {([['alle', 'Alle'], ['high', 'High'], ['medium', 'Medium'], ['low', 'Low']] as const).map(([k, lbl]) => (
          <button
            key={k}
            type="button"
            onClick={() => setPrioFilter(k)}
            style={{ flex: '1 1 auto', padding: '8px 3px', fontSize: 12, fontWeight: 700, textAlign: 'center', color: prioFilter === k ? C.lt1 : '#5E7184', background: prioFilter === k ? C.accent1 : 'transparent' }}
          >
            {lbl}
          </button>
        ))}
      </div>

      {goals.length === 0 ? (
        <div style={{ fontSize: 13, color: C.muted, padding: '4px 0' }}>
          {prioFilter === 'alle' ? 'Keine Ziele in dieser Säule.' : `Keine Ziele mit Priorität ${PRIORITY_LABELS[prioFilter]}.`}
        </div>
      ) : (
        goals.map((g) => goalRow(g, pillar.color))
      )}
    </section>
  );
}

/* ======================= INITIATIVE EDITOR ======================= */
function InitiativeSheet(props: {
  goalName: string;
  initial: Initiative | null;
  onSave: (name: string, description: string, priority: Priority) => void;
  onDelete?: () => void;
  onClose: () => void;
}) {
  const { goalName, initial, onSave, onDelete, onClose } = props;
  const [name, setName] = useState(initial?.name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [priority, setPriority] = useState<Priority>(initial?.priority ?? 'medium');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const canSave = name.trim() !== '';

  const label = (txt: string) => (
    <div style={{ fontSize: 11, letterSpacing: '.12em', textTransform: 'uppercase', color: C.greyFooter, fontWeight: 700, margin: '16px 0 8px' }}>{txt}</div>
  );

  return (
    <div onClick={onClose} style={{ position: 'absolute', inset: 0, background: 'rgba(14,23,33,.4)', zIndex: 30, display: 'flex', alignItems: 'flex-end', animation: 'tkFade .18s ease' }}>
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ width: '100%', maxHeight: '92vh', overflowY: 'auto', background: C.lt1, animation: 'tkRise .26s cubic-bezier(.16,.84,.44,1)', boxShadow: '0 -8px 30px rgba(14,23,33,.2)' }}
      >
        <div style={{ background: C.accent1, padding: '14px 20px 16px' }}>
          <div style={{ width: 38, height: 4, background: 'rgba(255,255,255,.45)', margin: '0 auto 14px' }} />
          <div style={{ fontSize: 20, fontWeight: 700, color: C.lt1 }}>{initial ? 'Initiative bearbeiten' : 'Neue Initiative'}</div>
          <div style={{ fontSize: 12, color: 'rgba(255,255,255,.85)', marginTop: 4, lineHeight: 1.4 }}>{goalName}</div>
        </div>
        <div style={{ padding: '4px 20px 24px' }}>
          {label('Name')}
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Wie heißt die Initiative?"
            style={{ width: '100%', border: '1px solid ' + (canSave ? '#D5DBDF' : C.critical), padding: '11px 12px', fontSize: 15, color: C.dk1, background: C.lt2, outline: 'none' }}
          />

          {label('Beschreibung')}
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Worum geht es, was ist das Zielbild?"
            style={{ width: '100%', height: 88, resize: 'none', border: '1px solid #D5DBDF', padding: '11px 12px', fontSize: 14, lineHeight: 1.45, color: C.dk1, outline: 'none', background: C.lt2 }}
          />

          {label('Priorität')}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {PRIORITIES.map((p) => (
              <TaskPill key={p} text={PRIORITY_LABELS[p]} on={priority === p} onClick={() => setPriority(p)} />
            ))}
          </div>

          <div style={{ display: 'flex', gap: 10, marginTop: 22 }}>
            <button type="button" onClick={onClose} style={{ flex: 1, padding: 13, background: C.lt2, color: C.dk1, fontSize: 14, fontWeight: 700 }}>Abbrechen</button>
            <button
              type="button"
              onClick={() => { if (canSave) onSave(name.trim(), description.trim(), priority); }}
              disabled={!canSave}
              style={{ flex: 2, padding: 13, background: canSave ? C.accent1 : '#C7CFD4', color: C.lt1, fontSize: 14, fontWeight: 700, cursor: canSave ? 'pointer' : 'not-allowed' }}
            >
              Speichern
            </button>
          </div>

          {onDelete &&
            (confirmDelete ? (
              <div style={{ marginTop: 12, padding: '12px 13px', background: '#FBE9F0', border: '1px solid ' + C.critical }}>
                <div style={{ fontSize: 13, color: C.dk1, fontWeight: 500, marginBottom: 10 }}>
                  Diese Initiative wirklich entfernen? Zugeordnete Aufgaben bleiben erhalten.
                </div>
                <div style={{ display: 'flex', gap: 10 }}>
                  <button type="button" onClick={() => setConfirmDelete(false)} style={{ flex: 1, padding: 11, background: C.lt2, color: C.dk1, fontSize: 13, fontWeight: 700 }}>Abbrechen</button>
                  <button type="button" onClick={onDelete} style={{ flex: 1, padding: 11, background: C.critical, color: C.lt1, fontSize: 13, fontWeight: 700 }}>Entfernen</button>
                </div>
              </div>
            ) : (
              <button type="button" onClick={() => setConfirmDelete(true)} style={{ width: '100%', marginTop: 10, padding: 11, background: 'transparent', color: C.critical, fontSize: 13, fontWeight: 700 }}>Initiative entfernen</button>
            ))}
        </div>
      </div>
    </div>
  );
}

/** German short day label from a YYYY-MM-DD key, e.g. "Mi., 17.06.". */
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

/* ======================= TASK EDITOR ======================= */
function TodoSheet(props: {
  initial: Todo | null;
  projects: Project[];
  initiatives: Initiative[];
  /** preselected initiative for a new task created from the goals tab */
  presetInitiativeId?: string | null;
  onSave: (t: Todo) => void;
  onDelete?: () => void;
  /** Persist a confirmed log entry immediately (already-saved tasks only), so
   *  it survives even if the sheet is closed without "Speichern". */
  onAddLog?: (todoId: string, entry: TodoLogEntry) => void;
  /** Persist a log-entry deletion immediately (already-saved tasks only). */
  onDeleteLog?: (todoId: string, entry: TodoLogEntry) => void;
  onClose: () => void;
}) {
  const { initial, projects, initiatives, presetInitiativeId, onSave, onDelete, onAddLog, onDeleteLog, onClose } = props;
  const [title, setTitle] = useState(initial?.title ?? '');
  const [projectId, setProjectId] = useState<string | null>(initial?.projectId ?? null);
  const [plannedMin, setPlannedMin] = useState(initial?.plannedMin ?? 30);
  const [urgency, setUrgency] = useState(initial?.urgency ?? 2);
  const [importance, setImportance] = useState(initial?.importance ?? 2);
  const [zug, setZug] = useState<boolean>(initial?.zug ?? false);
  const [initiativeId, setInitiativeId] = useState<string | null>(initial?.initiativeId ?? presetInitiativeId ?? null);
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
      urgency,
      importance,
      drawing: initial?.drawing ?? null,
      photo,
      zug,
      archived: initial?.archived ?? false,
      // sub-activities are no longer captured here – existing ones pass through
      checklist: initial?.checklist ?? [],
      log,
      initiativeId,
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

          {label('Initiative (Ziele 2026)')}
          <select
            value={initiativeId ?? ''}
            onChange={(e) => setInitiativeId(e.target.value || null)}
            style={{ width: '100%', border: '1px solid #D5DBDF', padding: '11px 12px', fontSize: 14, color: C.dk1, background: C.lt2, outline: 'none' }}
          >
            <option value="">— Keine —</option>
            {GOALS.map((g) => {
              const inis = initiatives.filter((i) => i.goalId === g.id && !i.archived).sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name, 'de'));
              if (inis.length === 0) return null;
              return (
                <optgroup key={g.id} label={g.name}>
                  {inis.map((i) => (
                    <option key={i.id} value={i.id}>{i.name}</option>
                  ))}
                </optgroup>
              );
            })}
            {(() => {
              const sel = initiativeId ? initiatives.find((i) => i.id === initiativeId) : null;
              if (initiativeId && (!sel || sel.archived)) {
                return (
                  <optgroup label="Entfernt">
                    <option value={initiativeId}>{sel ? `${sel.name} (entfernt)` : '(unbekannt)'}</option>
                  </optgroup>
                );
              }
              return null;
            })()}
          </select>

          {label('Aufgabe')}
          <textarea value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Was ist zu tun?" style={{ width: '100%', height: 64, resize: 'none', border: '1px solid #D5DBDF', padding: '11px 12px', fontSize: 15, lineHeight: 1.4, color: C.dk1, outline: 'none', background: C.lt2, userSelect: 'text', WebkitUserSelect: 'text' }} />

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

          {label('Fristigkeit')}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {URGENCY_ORDER.map((v) => (
              <TaskPill key={v} text={URGENCY_LABELS[v]} on={urgency === v} onClick={() => setUrgency(v)} />
            ))}
          </div>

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
