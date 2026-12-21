// The one-line summary every ImpactItem carries (types.ts ImpactItem.summary): the outcome first, at most 90
// characters, no semicolons, no quote of Jira's error text, never claiming more than the item's consequence. Each
// summary is built next to the consequence it shortens (verdicts.ts and change-*.ts); these helpers only keep it short.

export const SUMMARY_MAX = 90;

/** Whether a summary keeps to the contract: not empty, at most 90 characters, no semicolon. */
export function summaryFits(s: string): boolean {
  return s.trim().length > 0 && s.length <= SUMMARY_MAX && !s.includes(';');
}

/**
 * The first candidate that fits. The last candidate is the fallback: a fixed sentence that always fits (it names no
 * field, transition or project), so a long name never makes a summary run over.
 */
export function fit(...candidates: readonly string[]): string {
  for (const c of candidates) if (summaryFits(c)) return c;
  return candidates[candidates.length - 1] ?? '';
}

/** 'the field ...' at the start of a summary becomes 'The field ...'. */
function capital(s: string): string {
  return s.startsWith('the field') ? `T${s.slice(1)}` : s;
}

/** 'The board ...' -> 'the board ...' when joined after other words; 'JQL ...' and other capitals are kept. */
export function lowerLead(s: string): string {
  return /^[A-Z][a-z]/.test(s) && !/^Jira\b/.test(s) ? `${s.charAt(0).toLowerCase()}${s.slice(1)}` : s;
}

/**
 * A summary built with the field's name, then with "the field" in its place (for a name too long to fit), as
 * candidates for fit(): fit(...named('Severity', (f) => `Returns no issues once ${f} is in the trash`), fallback).
 */
export function named(fieldName: string, build: (f: string) => string): string[] {
  return [capital(build(fieldName)), capital(build('the field'))];
}

/** The most project keys a consequence or "what" lists before "and N more projects" (as text.ts HEADLINE_KEY_MAX). */
export const SENTENCE_KEY_MAX = 8;

/**
 * 'APPS, PAPI, PDASH', or the first SENTENCE_KEY_MAX keys and 'and 293 more projects': a sentence about a JQL text that
 * covers most of a large site stays short.
 */
export function keyList(keys: readonly string[], max = SENTENCE_KEY_MAX): string {
  if (keys.length <= max) return keys.join(', ');
  const more = keys.length - max;
  return `${keys.slice(0, max).join(', ')} and ${more} more ${more === 1 ? 'project' : 'projects'}`;
}

/**
 * Keys joined with "and" ('APPS, ITS and PAPI') for a sentence that reads them as a list, or keyList's capped form
 * past SENTENCE_KEY_MAX ('A, B, ... and 22 more projects').
 */
export function andKeys(keys: readonly string[], max = SENTENCE_KEY_MAX): string {
  if (keys.length > max) return keyList(keys, max);
  return keys.length <= 1 ? (keys[0] ?? '') : `${keys.slice(0, -1).join(', ')} and ${keys[keys.length - 1]}`;
}

/** The summary of FIELD_SCHEMES_REFUSAL (field-model.ts): a change this site's field model does not have. */
export const FIELD_SCHEMES_REFUSAL_SUMMARY = 'Not judged: this site uses field schemes, so the change does not apply';
