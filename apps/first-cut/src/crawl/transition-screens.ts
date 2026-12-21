// The transitions of a workflow that show a screen, as the workflows stage keeps them on each WorkflowRec. A
// WorkflowRuleRef records a transition's screen only for a transition with a rule naming a custom field; most
// transition screens (Resolve Issue, Close Issue) carry no such rule, so the reports need this list to find every
// transition whose screen holds a field. src/model/types.ts is fixed, so the members live here: the stage stores
// WorkflowRecWithScreens records, and readers take them back with the functions below, which answer null for a record
// stored before these members were kept. Nothing here is about people: transition, status and screen ids and names.
import type { WorkflowRec } from '../model/types';
import { SKIP_MARKER } from './shared';

/** One transition that shows a screen. */
export interface TransitionScreenRec {
  transitionId: string;
  transitionName: string;
  /** the status the transition goes to, by name, when known */
  toStatusName: string | null;
  /** the screen's id; null when Jira says the transition shows a screen but gives no id for it */
  screenId: string | null;
}

/** What the workflows stage stores on a WorkflowRec beyond its declared members. */
export interface WorkflowScreenFacts {
  /** every transition of the workflow that shows a screen, in Jira's order (empty when none does) */
  transitionScreens: TransitionScreenRec[];
  /**
   * Whether projectIds and schemeIds were read: Jira answered the workflow's projectUsages (the newer API; read for a
   * workflow with a rule naming a custom field, or with a transition screen that holds one or may hold one), or the
   * deprecated search expanded them. False when not asked, or when the read failed (then the stage warned).
   */
  projectsRead: boolean;
}

export type WorkflowRecWithScreens = WorkflowRec & WorkflowScreenFacts;

/** A transition that shows a screen, with its workflow. */
export interface TransitionOnScreen extends TransitionScreenRec {
  workflowId: string;
  workflowName: string;
}

function isTransitionScreen(v: unknown): v is TransitionScreenRec {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return typeof o['transitionId'] === 'string' && typeof o['transitionName'] === 'string'
    && (o['toStatusName'] === null || typeof o['toStatusName'] === 'string')
    && (o['screenId'] === null || typeof o['screenId'] === 'string');
}

/** The workflow's transitions that show a screen; null when the record does not carry them (stored before they were kept). */
export function transitionScreensOf(w: WorkflowRec): TransitionScreenRec[] | null {
  const list = (w as Partial<WorkflowScreenFacts>).transitionScreens;
  return Array.isArray(list) ? list.filter(isTransitionScreen) : null;
}

/** Whether the workflow's projects were read (WorkflowScreenFacts.projectsRead); null when the record does not say. */
export function workflowProjectsRead(w: WorkflowRec): boolean | null {
  const v = (w as Partial<WorkflowScreenFacts>).projectsRead;
  return typeof v === 'boolean' ? v : null;
}

/**
 * Every transition of these workflows that shows a screen, with its workflow; null when any workflow record does not
 * carry its list (a snapshot stored before the lists were kept: then only the transitions on workflow rule refs are known).
 */
export function transitionsOnScreens(workflows: readonly WorkflowRec[]): TransitionOnScreen[] | null {
  const out: TransitionOnScreen[] = [];
  for (const w of workflows) {
    const list = transitionScreensOf(w);
    if (list === null) return null;
    for (const t of list) out.push({ ...t, workflowId: w.id, workflowName: w.name });
  }
  return out;
}

/** The transitions that show this screen (transitionsOnScreens); null when not every workflow carries its list. */
export function transitionsShowingScreen(workflows: readonly WorkflowRec[], screenId: string): TransitionOnScreen[] | null {
  const all = transitionsOnScreens(workflows);
  return all === null ? null : all.filter((t) => t.screenId === screenId);
}

/**
 * The screens the workflows stage treats as holding a custom field when it decides which workflows' projects to read:
 * the screens of the screens stage's field uses, or 'unknown' when that stage did not finish or could not list some
 * field's screens (then any transition screen may hold a custom field). `stageStatus` and `warnings` are the screens
 * stage's; undefined outside the consumer, where the field uses are taken as complete.
 */
export function screensHoldingCustomFields(
  uses: readonly { screenId: string }[],
  stageStatus: string | undefined,
  warnings: readonly string[] | undefined,
): ReadonlySet<string> | 'unknown' {
  if (stageStatus !== undefined && stageStatus !== 'done') return 'unknown';
  // src/crawl/screens.ts screensOfField: "screens: <status> on /rest/api/3/field/<id>/screens; the screens of <id> could
  // not be listed ...", or past the warning cap the folded "screens: the screens of N more fields could not be listed ..."
  const fieldUnlisted = (w: string) => w.startsWith('screens: the screens of ') || /^screens: \d{3} on \/rest\/api\/3\/field\/[^/\s]+\/screens; /.test(w);
  // a stage that skipped itself (`screens: 403 on first call ...`) read nothing, whatever status it is given
  if ((warnings ?? []).some((w) => fieldUnlisted(w) || (w.startsWith('screens: ') && w.includes(SKIP_MARKER)))) return 'unknown';
  return new Set(uses.map((u) => u.screenId));
}

/** Whether a transition list has a screen that holds (or may hold) a custom field. */
export function showsCustomFieldScreen(list: readonly TransitionScreenRec[], holding: ReadonlySet<string> | 'unknown'): boolean {
  return list.some((t) => holding === 'unknown' || t.screenId === null || holding.has(t.screenId));
}
