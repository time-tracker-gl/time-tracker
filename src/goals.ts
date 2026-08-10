/** The 2026 company targets ("Ziele 2026") from the rpc targets slide.
 *  Hardcoded for now – the ids are stable so the list can later be replaced by
 *  admin-managed data without breaking stored references: user-created
 *  Initiatives (see src/types.ts) reference a Goal via goalId, tasks hang on
 *  an Initiative via Todo.initiativeId. */

/** One of the four target pillars ("Säulen"). */
export interface GoalPillar {
  id: string;
  name: string;
  /** accent colour for the pillar header, following the slide's gradient */
  color: string;
}

/** A 2026 goal (the Matrix-Lead items of the slide) within a pillar – the
 *  level user-created initiatives are attached to. */
export interface Goal {
  id: string;
  pillarId: string;
  name: string;
}

export const GOAL_PILLARS: GoalPillar[] = [
  { id: 'financial-growth', name: 'Financial Growth', color: '#2E64C8' },
  { id: 'employee-centricity', name: 'Employee Centricity', color: '#6A3BB5' },
  { id: 'client-centricity', name: 'Client Centricity', color: '#A62B8F' },
  { id: 'operational-excellence', name: 'Operational Excellence', color: '#D62057' },
];

export const GOALS: Goal[] = [
  // Financial Growth
  { id: 'fg-hoeherpositionierung', pillarId: 'financial-growth', name: 'Gestaltung und Umsetzung der Höherpositionierung über Angebot und Kompetenz' },
  { id: 'fg-visibilitaet', pillarId: 'financial-growth', name: 'Erhöhung der Visibilität im Markt durch Communication Nuggets (z.B. LinkedIn, Website)' },
  { id: 'fg-industries-austausch', pillarId: 'financial-growth', name: 'Enger und aktiver Austausch mit den Industries zur Identifikation und Treiben von Accounts-Potenzialen' },
  { id: 'fg-potenzial-workshops', pillarId: 'financial-growth', name: 'Durchführung von Potenzial-Workshops bei BMW zur Identifikation von Cross- und Up-Selling-Potenzialen' },
  { id: 'fg-beziehungsfuehrung', pillarId: 'financial-growth', name: 'Strategische Beziehungsführung bei Kunden' },
  // Employee Centricity
  { id: 'ec-hoeherpositionierung', pillarId: 'employee-centricity', name: 'Gestaltung und Umsetzung der Höherpositionierung über Angebot und Kompetenz (z.B. Formulierung Selbstverständnis)' },
  { id: 'ec-wir-gefuehl', pillarId: 'employee-centricity', name: 'Stärkung des Advisory Wir-Gefühls' },
  { id: 'ec-lernpfad', pillarId: 'employee-centricity', name: 'Gestaltung und Festlegung des Advisory-Lernpfades' },
  { id: 'ec-ai-vision', pillarId: 'employee-centricity', name: 'Ausarbeitung AI-Vision und AI-Positionierung für Advisory (Offering & Arbeitsweise)' },
  // Client Centricity
  { id: 'cc-proaktivitaet', pillarId: 'client-centricity', name: 'Adaption und Umsetzung der Proaktivitäts-Maßnahmen für Advisory' },
  { id: 'cc-hoeherwertige-aufgaben', pillarId: 'client-centricity', name: 'Erschließen von höherwertigen Aufgaben und Projekten bei BMW' },
  { id: 'cc-impulse', pillarId: 'client-centricity', name: 'Generierung von Impulsen (mit AI-Bezug) zur Initiierung und Verstärkung von Kundenbeziehungen' },
  // Operational Excellence
  { id: 'oe-tools', pillarId: 'operational-excellence', name: 'Etablierung von Qualitäts- und Effizienz-unterstützenden Tools (z.B. rpc PPT Add-In)' },
  { id: 'oe-effizienzmassnahmen', pillarId: 'operational-excellence', name: 'Unterstützung in der Identifikation und Umsetzung von Effizienzmaßnahmen aus Sicht Advisory (Requirements & Lead in der Durchführung)' },
];
