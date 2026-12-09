export interface Project {
  id: string;
  /** legacy short code – no longer shown or edited, kept for stored data */
  code?: string;
  name: string;
  color: string;
  /** which section the project belongs to in the maintenance view */
  category: TodoCategory;
  /** manual order within its category (ascending) */
  sort: number;
  /** soft-deleted: hidden from maintenance & task assignment, but kept so the
   *  Reporting can still show historical tasks of a removed project. */
  archived?: boolean;
}

/** A single sub-activity in a running booking's detail checklist. */
export interface ChecklistItem {
  text: string;
  done: boolean;
}

/** One action the user noted on a task ("Log"); at = ISO datetime of creation. */
export interface TodoLogEntry {
  at: string;
  text: string;
}

/** A booking ("Buchung"/"Segment"): a contiguous interval on a project.
 *  start/end are minutes since midnight (0…1440). */
export interface Segment {
  id: string;
  pid: string;
  start: number;
  end: number;
  activity: string;
  /** planned end (minutes since midnight) shown in the project detail; null = open */
  plannedEnd?: number | null;
  /** sub-activity checklist for the project detail view */
  checklist?: ChecklistItem[];
  /** the ToDo this booking was started from (for archiving on "Erledigt") */
  todoId?: string | null;
}

/** A booking together with the day it belongs to (YYYY-MM-DD), used for
 *  multi-day aggregation in the Reporting views. */
export interface DaySegment extends Segment {
  day: string;
}

/** Bottom-nav entries. */
export type Tab = 'aiimport' | 'heute' | 'tasks' | 'matrix' | 'fokus' | 'report' | 'admin';

/** A task proposed by an AI, waiting in the "AI-Import" tab (table ai_inbox).
 *  payload is one task in the import format (titel, projekt, faellig_am, …),
 *  validated with candidateFromRaw before it is shown. */
export interface InboxItem {
  id: string;
  /** who proposed it, e.g. 'meinGPT' or 'JSON' */
  source: string;
  /** origin as stated by the AI (meeting title/date) */
  quelle: string;
  payload: unknown;
  createdAt: string;
}

/** A personal access key for the meinGPT MCP server (only its hash is stored). */
export interface ApiToken {
  id: string;
  name: string;
  hint: string;
  createdAt: string;
  lastUsedAt: string | null;
}

/** Priority of a 2026 goal or initiative; drives sorting and filtering in the
 *  goals tab. */
export type Priority = 'high' | 'medium' | 'low';

/** Per-user setting for one of the fixed 2026 goals (see src/goals.ts) –
 *  currently just its priority. */
export interface GoalPref {
  goalId: string;
  priority: Priority;
}

/** A user-created initiative ("Initiative"): a project-like undertaking that
 *  contributes to one of the 2026 goals (goalId references a Goal in
 *  src/goals.ts). Tasks reference an initiative via Todo.initiativeId. */
export interface Initiative {
  id: string;
  goalId: string;
  name: string;
  description: string;
  priority: Priority;
  /** manual order within its goal (ascending) */
  sort: number;
  /** soft-deleted: hidden from the goals view & assignment, but kept so tasks
   *  that reference it stay visible. */
  archived?: boolean;
}

export type TodoCategory = 'projekt' | 'akquise' | 'intern';

/** A "Daily Task" / ToDo the user wants to get done today.
 *  urgency is a stable option id (0..6; semantic order sofort … später lives in
 *  URGENCY_ORDER), importance 0..4 (very high … very low); the list is sorted
 *  ascending by (urgency rank + importance). */
export interface Todo {
  id: string;
  title: string;
  /** free-text description / details below the title */
  description?: string;
  category: TodoCategory;
  /** optional concrete project this ToDo maps to (used when handing it to the
   *  Buchungen view); null = none picked yet. */
  projectId: string | null;
  /** planned duration in minutes */
  plannedMin: number;
  /** actually needed duration in minutes, measured by the focus countdown when the
   *  task was completed via "Erledigt"; null = completed without timing. */
  actualMin?: number | null;
  /** day the task was archived/completed (YYYY-MM-DD); drives the Archive's time
   *  slice filter now that tasks no longer create bookings. */
  completedAt?: string | null;
  urgency: number;
  importance: number;
  /** optional hand-drawn sketch as a PNG data URL (no recognition) */
  drawing: string | null;
  /** optional photo as a JPEG data URL, downscaled client-side on capture */
  photo?: string | null;
  /** can be done "on the train" – highlighted in the lists */
  zug: boolean;
  /** archived (e.g. after "Erledigt") – kept in storage but hidden from lists */
  archived: boolean;
  /** sub-activities (legacy – no longer captured in the editor, but old data
   *  stays visible in the countdown panel and list badge) */
  checklist: ChecklistItem[];
  /** actions the user logged on this task, newest first */
  log?: TodoLogEntry[];
  /** Ziele 2026: id of the Initiative this task belongs to (the goal follows
   *  from the initiative); null = not assigned. */
  initiativeId?: string | null;
  /** day (YYYY-MM-DD) the task was put on the "Heute" list; a past day counts
   *  as not marked, so the list empties itself at midnight. */
  todayDay?: string | null;
  /** manual position within the Heute list (ascending) */
  todaySort?: number | null;
  /** optional due date (YYYY-MM-DD); when set, the urgency is derived from it
   *  every day (see urgencyForDue in App.tsx) */
  dueDate?: string | null;
  /** day the task was last put on the Heute list automatically because it was
   *  due – so a manual removal on that day sticks */
  dueAddedOn?: string | null;
  /** Fokus: what the task should achieve */
  goal?: string;
  /** Fokus: the planned result object (e.g. "Angebot als PDF") */
  deliverable?: string;
  /** Fokus: the customer the task is for (free text) */
  customer?: string;
  /** ISO timestamp the task was put in focus; at most one open task has it
   *  (null = not in focus). Activities are stored in `checklist`. */
  focusedAt?: string | null;
}
export type TileLayout = 'grid' | 'sized' | 'list';
export type ReportPeriod = 'heute' | 'woche' | 'monat' | 'jahr' | 'zeitraum';

export interface Gap {
  start: number;
  end: number;
}
