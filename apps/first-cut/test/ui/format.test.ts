// The page's pure helpers (ui/src/format.ts): labels, times, sorting, the crawl trace, the not-covered list, and the
// selector options derived from a report.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { FieldOptions, FieldSummary } from '../../src/api';
import type { ImpactReport } from '../../src/impact/types';
import type { CrawlStatus, FieldRec, Snapshot, StageMeta } from '../../src/model/types';
import { impactOf } from '../../src/impact/engine';
import { notCovered } from '../../src/impact/text';
import { coverageOf } from '../../src/resolver-deps';
import { FX_FIELD, fixtureSnapshot } from '../../ui/src/fixture-snapshot';
import { emptySnapshot } from '../../src/model/types';
import {
  KINDS_BY_MODEL, NEVER_READ, STAGE_EXPLAINER, STAGE_LABEL, changeLabel, durationLabel, fieldModelOfCoverage, fieldTypeLabel, filterFields, isModelSkip,
  kindLabel, lastUsedLabel, modelSkipNote, noProjectText, noReachReasonOf, noSchemeReason, notCoveredLines, optionsFromReport, projectOptionsFromReport, reachLabel, relativeTime,
  schemeBlock, schemeHoldDetail, failedRunOutcome, schemeOptionLabel, schemeState, siteUrl, sortFields, traceLines, andList, formatDateTime, reachCountLabel, readableDates,
  countsSummary, requiredFor, requirementDirections, requirementSplit, noLinkReason, versionLabel, warningText, inlineCodeParts, withWorkTypeNames,
  searchOfLink, KEY_LIST_MAX, projectKeysText, schemeChangeSentence, schemeCoversEveryProject, WORK_TYPE_LIST_MAX, workTypeListText,
  changeLabelFull, keptLine, lastUsedPhrase, MAX_OPEN_URL_LENGTH, linkTooLong, openableUrl,
} from '../../ui/src/format';
import { fieldSchemeSummary } from '../../scripts/crawl-local';
import { STAGES } from '../../src/model/types';
import { asAnswer, wantsFixture } from '../../ui/src/transport';
import { keysColumnClass, keysCoverEveryProject, rowKeysText } from '../../ui/src/format';

const NOW = new Date('2026-12-20T03:15:00.000Z');

function rec(id: string, name: string, extra: Partial<FieldRec> = {}): FieldRec {
  return { id, name, typeKey: null, schemaType: null, schemaItems: null, searcherKey: null, isLocked: false, lastUsedType: null, lastUsedAt: null, screensCount: null, contextsCount: null, description: null, clauseNames: [name], ...extra };
}

function summary(id: string, name: string, dependents: number, extra: Partial<FieldRec> = {}): FieldSummary {
  return { field: rec(id, name, extra), projectReach: 1, counts: { screens: dependents, fieldConfigs: 0, workflowRules: 0, filters: 0, boards: 0, requestTypes: 0, automationRules: 0 }, dependents };
}

describe('labels', () => {
  it('fieldTypeLabel humanises known Jira type keys and keeps unknown tails', () => {
    expect(fieldTypeLabel({ typeKey: 'com.atlassian.jira.plugin.system.customfieldtypes:select', schemaType: 'option' })).toBe('Select list (single)');
    expect(fieldTypeLabel({ typeKey: 'com.atlassian.jira.plugin.system.customfieldtypes:float', schemaType: 'number' })).toBe('Number');
    expect(fieldTypeLabel({ typeKey: 'com.pyxis.greenhopper.jira:gh-lexo-rank', schemaType: 'any' })).toBe('Rank');
    expect(fieldTypeLabel({ typeKey: 'com.example:weird-thing', schemaType: null })).toBe('Other type (weird-thing)');
    expect(fieldTypeLabel({ typeKey: null, schemaType: 'string' })).toBe('string');
    expect(fieldTypeLabel({ typeKey: null, schemaType: null })).toBe('Unknown type');
  });

  it('reachLabel', () => {
    expect(reachLabel(-1)).toBe('All projects (global context)');
    expect(reachLabel(0)).toBe('No projects');
    expect(reachLabel(1)).toBe('1 project');
    expect(reachLabel(4)).toBe('4 projects');
    expect(reachLabel(-1, 'fieldConfigurations')).toBe('All projects (global context)');
  });

  it('reachLabel on a field-schemes site: counts come from field schemes', () => {
    expect(reachLabel(-1, 'fieldSchemes')).toBe('All projects (field schemes)');
    expect(reachLabel(0, 'fieldSchemes')).toBe('No projects (in no field scheme)');
    expect(reachLabel(1, 'fieldSchemes')).toBe('1 project (field schemes)');
    expect(reachLabel(2, 'fieldSchemes')).toBe('2 projects (field schemes)');
  });

  it('reachLabel with the field model unknown: the count is the contexts\', never "global context" as if they decided', () => {
    expect(reachLabel(-1, 'unknown')).toBe('All projects by its contexts (field model not known)');
    expect(reachLabel(0, 'unknown')).toBe('No projects by its contexts (field model not known)');
    expect(reachLabel(1, 'unknown')).toBe('1 project by its contexts (field model not known)');
    expect(reachLabel(3, 'unknown')).toBe('3 projects by its contexts (field model not known)');
  });

  it('every stage, the new fieldSchemes stage included, has a label and an explainer', () => {
    for (const st of STAGES) {
      expect(STAGE_LABEL[st]).toBeTruthy();
      expect(STAGE_EXPLAINER[st]).toBeTruthy();
    }
    expect(STAGE_LABEL.fieldSchemes).toBe('Field schemes');
  });

  it('lastUsedLabel follows Jira lastUsed.type', () => {
    expect(lastUsedLabel({ lastUsedType: 'TRACKED', lastUsedAt: '2026-12-20T03:10:00.000Z' }, NOW)).toBe('5 min ago');
    expect(lastUsedLabel({ lastUsedType: 'TRACKED', lastUsedAt: null }, NOW)).toBe('tracked, no date');
    expect(lastUsedLabel({ lastUsedType: 'NOT_TRACKED', lastUsedAt: null }, NOW)).toBe('not tracked');
    expect(lastUsedLabel({ lastUsedType: 'NO_INFORMATION', lastUsedAt: null }, NOW)).toBe('no information');
    expect(lastUsedLabel({ lastUsedType: null, lastUsedAt: null }, NOW)).toBe('unknown');
  });

  it('changeLabel names the target by name when known', () => {
    const names = { screens: new Map([['10100', 'ITS: Incident screen']]), configs: new Map([['10201', 'ITS config']]), projects: new Map([['10000', 'ITS']]) };
    expect(changeLabel({ kind: 'delete' })).toBe('Delete the field');
    expect(changeLabel({ kind: 'rename', newName: ' Sev ' })).toBe('Rename to \u201cSev\u201d');
    expect(changeLabel({ kind: 'rename', newName: '' })).toBe('Rename (type a new name)');
    expect(changeLabel({ kind: 'removeFromScreen', screenId: '10100' }, names)).toBe('Remove from screen \u201cITS: Incident screen\u201d');
    expect(changeLabel({ kind: 'removeFromScreen', screenId: '9' }, names)).toBe('Remove from screen \u201c9\u201d');
    expect(changeLabel({ kind: 'hide', configId: '10201' }, names)).toBe('Hide in field configuration \u201cITS config\u201d');
    expect(changeLabel({ kind: 'narrowContext', keepProjectIds: ['10000', '77'] }, names)).toBe('Restrict to ITS, 77');
    expect(changeLabel({ kind: 'narrowContext', keepProjectIds: [] }, names)).toBe('Remove from every project (delete its contexts)');
  });

  it('Restrict to projects keeping many projects names the first KEY_LIST_MAX keys and "and N more projects"; changeLabelFull has every key, for a title', () => {
    const ids = Array.from({ length: 55 }, (_, i) => String(20001 + i));
    const projects = new Map(ids.map((id, i) => [id, `PRJ${i + 1}`]));
    const change = { kind: 'narrowContext' as const, keepProjectIds: ids };
    expect(changeLabel(change, { projects })).toBe('Restrict to PRJ1, PRJ2, PRJ3, PRJ4, PRJ5, PRJ6, PRJ7, PRJ8 and 47 more projects');
    expect(changeLabelFull(change, { projects })).toBe(`Restrict to ${ids.map((id) => projects.get(id)).join(', ')}`);
    // up to KEY_LIST_MAX keys: nothing is shortened, so no title
    const few = { kind: 'narrowContext' as const, keepProjectIds: ids.slice(0, KEY_LIST_MAX) };
    expect(changeLabel(few, { projects })).toBe(`Restrict to ${ids.slice(0, KEY_LIST_MAX).map((id) => projects.get(id)).join(', ')}`);
    expect(changeLabelFull(few, { projects })).toBeNull();
    expect(changeLabelFull({ kind: 'delete' })).toBeNull();
    expect(keptLine(55, 60, 'PRJ1, PRJ2 and 53 more projects')).toBe('Keeping 55 of the 60 projects listed: PRJ1, PRJ2 and 53 more projects.');
    expect(keptLine(1, 1, 'ITS')).toBe('Keeping ITS.');
  });

  it('lastUsedPhrase reads after a middle dot in the Field page lede for every lastUsed type', () => {
    const now = new Date('2026-12-21T08:12:00.000Z');
    expect(lastUsedPhrase({ lastUsedType: 'TRACKED', lastUsedAt: '2026-12-17T08:12:00.000Z' }, now)).toBe('last used 4 days ago');
    expect(lastUsedPhrase({ lastUsedType: 'TRACKED', lastUsedAt: null }, now)).toBe('last use tracked by Jira, but no date given');
    expect(lastUsedPhrase({ lastUsedType: 'NOT_TRACKED', lastUsedAt: null }, now)).toBe('last use not tracked by Jira');
    expect(lastUsedPhrase({ lastUsedType: 'NO_INFORMATION', lastUsedAt: null }, now)).toBe('Jira has no last-use date for it');
    expect(lastUsedPhrase({ lastUsedType: null, lastUsedAt: null }, now)).toBe('last use not known');
    // the Fields table's column words stay as they were
    expect(lastUsedLabel({ lastUsedType: 'NO_INFORMATION', lastUsedAt: null }, now)).toBe('no information');
  });

  it('changeLabel names the field scheme and the work types of a field-scheme change', () => {
    const names = { schemes: new Map([['36', 'Quillbrook Apps field scheme']]), workTypes: new Map([['10015', 'Bug'], ['10012', 'Task']]) };
    expect(changeLabel({ kind: 'removeFromFieldScheme', schemeId: '36' }, names)).toBe('Remove from field scheme \u201cQuillbrook Apps field scheme\u201d');
    expect(changeLabel({ kind: 'removeFromFieldScheme', schemeId: '36', workTypeIds: ['10015', '77'] }, names)).toBe('Remove from field scheme \u201cQuillbrook Apps field scheme\u201d for \u201cBug\u201d and \u201c77\u201d');
    expect(changeLabel({ kind: 'setRequiredInFieldScheme', schemeId: '36', required: false }, names)).toBe('Make optional in field scheme \u201cQuillbrook Apps field scheme\u201d');
    expect(changeLabel({ kind: 'setRequiredInFieldScheme', schemeId: '9', required: true, workTypeIds: ['10012'] }, names)).toBe('Make required in field scheme \u201c9\u201d for \u201cTask\u201d');
  });
});

describe('change chips and the field scheme selector', () => {
  type Scheme = FieldOptions['fieldSchemes'][number];
  const scheme = (p: Partial<Scheme>): Scheme => ({ id: '36', name: 'Quillbrook Apps field scheme', isDefault: false, projectKeys: ['APPS'], holdsField: true, isRequired: false, workTypeIds: [], canRemove: true, canChangeRequired: true, ...p });
  const wt = new Map([['10000', 'Epic'], ['10014', 'Story']]);

  it('KINDS_BY_MODEL: field schemes, field configurations, unknown', () => {
    expect(KINDS_BY_MODEL.fieldSchemes).toEqual(['delete', 'rename', 'removeFromScreen', 'removeFromFieldScheme', 'setRequiredInFieldScheme']);
    expect(KINDS_BY_MODEL.fieldConfigurations).toEqual(['delete', 'rename', 'removeFromScreen', 'hide', 'narrowContext']);
    expect(KINDS_BY_MODEL.unknown).toEqual(['delete', 'rename', 'removeFromScreen']);
  });

  it('kindLabel: one requirement chip that says which way it flips', () => {
    expect(kindLabel('setRequiredInFieldScheme', true)).toBe('Make required in field scheme');
    expect(kindLabel('setRequiredInFieldScheme', false)).toBe('Make optional in field scheme');
    expect(kindLabel('removeFromFieldScheme', true)).toBe('Remove from field scheme');
    expect(kindLabel('hide', true)).toBe('Hide in field configuration');
  });

  it('schemeBlock: a scheme that does not hold the field, or where Jira withholds the operation, cannot take the change', () => {
    expect(schemeBlock(scheme({}), 'removeFromFieldScheme')).toBeNull();
    expect(schemeBlock(scheme({ holdsField: false }), 'removeFromFieldScheme')).toBe('does not hold the field');
    expect(schemeBlock(scheme({ holdsField: false }), 'setRequiredInFieldScheme')).toBe('does not hold the field');
    expect(schemeBlock(scheme({ canRemove: false }), 'removeFromFieldScheme')).toBe('Jira does not allow removing this field from it');
    expect(schemeBlock(scheme({ canRemove: false }), 'setRequiredInFieldScheme')).toBeNull();
    expect(schemeBlock(scheme({ canChangeRequired: false }), 'setRequiredInFieldScheme')).toBe('Jira does not allow changing whether this field is required in it');
  });

  it('schemeState, schemeHoldDetail and schemeOptionLabel ("name · KEY, KEY · state")', () => {
    expect(schemeState(scheme({ isRequired: true }), wt)).toBe('holds it, required');
    expect(schemeState(scheme({}), wt)).toBe('holds it, optional');
    // no per-work-type flag: not required on those work types, as the engine reads it (requiredForWorkType)
    expect(schemeState(scheme({ isRequired: null, workTypeIds: ['10000', '10014'] }), wt)).toBe('holds it for Epic, Story only, optional');
    expect(schemeState(scheme({ holdsField: false, isRequired: null }), wt)).toBe('does not hold the field');
    expect(schemeHoldDetail(scheme({ isRequired: true }), wt)).toBe('required');
    expect(schemeHoldDetail(scheme({ isRequired: null, workTypeIds: ['10014'] }), wt)).toBe('optional for Story only');
    expect(schemeOptionLabel(scheme({ isRequired: true }), 'removeFromFieldScheme', wt)).toBe('Quillbrook Apps field scheme · APPS · holds it, required');
    expect(schemeOptionLabel(scheme({ id: '1', name: 'Default Field Scheme', isDefault: true, projectKeys: ['PAPI', 'PDASH'], holdsField: false, isRequired: null }), 'removeFromFieldScheme', wt)).toBe('Default Field Scheme (default) · PAPI, PDASH · does not hold the field');
    expect(schemeOptionLabel(scheme({ canRemove: false, projectKeys: [] }), 'removeFromFieldScheme', wt)).toBe('Quillbrook Apps field scheme · no live project · holds it, optional · Jira does not allow removing this field from it');
  });

  it('the requirement is worded from the per-work-type flags, as the engine reads them', () => {
    const restricted = scheme({ isRequired: null, workTypeIds: ['10000', '10014'] });
    const both = [{ workTypeId: '10000', isRequired: true }, { workTypeId: '10014', isRequired: true }];
    const one = [{ workTypeId: '10000', isRequired: true }, { workTypeId: '10014', isRequired: false }];
    // required on every work type it is limited to: "required", never "available"
    expect(schemeHoldDetail(restricted, wt, both)).toBe('required for Epic, Story only');
    expect(schemeState(restricted, wt, both)).toBe('holds it for Epic, Story only, required');
    expect(schemeOptionLabel(restricted, 'setRequiredInFieldScheme', wt, both)).toBe('Quillbrook Apps field scheme · APPS · holds it for Epic, Story only, required');
    expect(schemeHoldDetail(restricted, wt, one)).toBe('for Epic, Story only: required for Epic, optional for Story');
    expect(schemeState(restricted, wt, one)).toBe('holds it for Epic, Story only: required for Epic, optional for Story');
    // scheme-wide setting with a per-work-type override
    expect(schemeHoldDetail(scheme({ isRequired: false }), wt, [{ workTypeId: '10014', isRequired: true }])).toBe('optional, required for Story');
    expect(schemeState(scheme({ isRequired: true }), wt, [{ workTypeId: '10014', isRequired: false }])).toBe('holds it, required, optional for Story');
    expect(requiredFor(restricted, both, '10000')).toBe(true);
    expect(requiredFor(scheme({ isRequired: true }), [], '10014')).toBe(true);
    expect(requiredFor(scheme({ isRequired: true }), [{ workTypeId: '10014', isRequired: false }], '10014')).toBe(false);
  });

  it('requirementDirections offers the direction that changes something, both when mixed', () => {
    const restricted = scheme({ isRequired: null, workTypeIds: ['10000', '10014'] });
    const all = [{ workTypeId: '10000', isRequired: true }, { workTypeId: '10014', isRequired: true }];
    const none = [{ workTypeId: '10000', isRequired: false }, { workTypeId: '10014', isRequired: false }];
    const mixed = [{ workTypeId: '10000', isRequired: true }, { workTypeId: '10014', isRequired: false }];
    const offered = ['10000', '10014'];
    expect(requirementDirections(restricted, requirementSplit(restricted, all, offered))).toEqual(['optional']);
    expect(requirementDirections(restricted, requirementSplit(restricted, none, offered))).toEqual(['required']);
    expect(requirementSplit(restricted, mixed, offered)).toEqual({ required: ['10000'], optional: ['10014'] });
    expect(requirementDirections(restricted, requirementSplit(restricted, mixed, offered))).toEqual(['required', 'optional']);
    // no work type known: the scheme-wide setting decides, as before
    expect(requirementDirections(scheme({ isRequired: true }), requirementSplit(scheme({ isRequired: true }), [], []))).toEqual(['optional']);
    expect(requirementDirections(scheme({ isRequired: false }), requirementSplit(scheme({ isRequired: false }), [], []))).toEqual(['required']);
  });

  it('noSchemeReason says why a field-scheme chip is disabled', () => {
    expect(noSchemeReason([], 'removeFromFieldScheme')).toBe('The snapshot lists no field scheme with a live project.');
    expect(noSchemeReason([scheme({ holdsField: false })], 'removeFromFieldScheme')).toBe('No field scheme holds this field.');
    expect(noSchemeReason([scheme({ canRemove: false })], 'removeFromFieldScheme')).toBe('Jira does not allow removing this field from any field scheme that holds it.');
    expect(noSchemeReason([scheme({ canChangeRequired: false })], 'setRequiredInFieldScheme')).toBe('Jira does not allow changing whether this field is required in any field scheme that holds it.');
  });
});

describe('times', () => {
  it('relativeTime', () => {
    expect(relativeTime(null, NOW)).toBe('never');
    expect(relativeTime('garbage', NOW)).toBe('garbage');
    expect(relativeTime('2026-12-20T03:14:50.000Z', NOW)).toBe('just now');
    expect(relativeTime('2026-12-20T03:00:00.000Z', NOW)).toBe('15 min ago');
    expect(relativeTime('2026-12-20T00:15:00.000Z', NOW)).toBe('3 h ago');
    expect(relativeTime('2026-12-19T03:15:00.000Z', NOW)).toBe('yesterday');
    expect(relativeTime('2026-12-08T03:15:00.000Z', NOW)).toBe('12 days ago');
    expect(relativeTime('2024-11-03T08:00:00.000Z', NOW)).toMatch(/2024/);
  });

  it('relativeTime counts days between local calendar dates from 24 hours on, so "yesterday" is always the date before today', () => {
    // the tests run in UTC (vitest.config.ts): 20 Dec 16:12 to 22 Dec 03:00 is 34.8 hours but two dates back
    expect(relativeTime('2026-12-20T16:12:31Z', new Date('2026-12-22T03:00:00Z'))).toBe('2 days ago');
    expect(relativeTime('2026-12-20T16:12:31Z', new Date('2026-12-22T04:12:31Z'))).toBe('2 days ago');
    // 47 hours, one date back
    expect(relativeTime('2026-12-21T00:30:00Z', new Date('2026-12-22T23:30:00Z'))).toBe('yesterday');
    // under 24 hours stays in hours, even across midnight
    expect(relativeTime('2026-12-21T22:00:00Z', new Date('2026-12-22T03:00:00Z'))).toBe('5 h ago');
    expect(relativeTime('2026-12-21T03:00:00Z', new Date('2026-12-22T02:00:00Z'))).toBe('23 h ago');
    expect(relativeTime('2026-11-22T12:00:00Z', new Date('2026-12-22T03:00:00Z'))).toBe('30 days ago');
  });

  it('relativeTime words the days by the viewer\'s own dates (Melbourne: the Overview case of 20 Dec 04:12 pm seen on 22 Dec 03:00 am)', () => {
    const before = process.env.TZ;
    process.env.TZ = 'Australia/Melbourne';
    try {
      // the zone took effect: 05:12 UTC is 4:12 pm in Melbourne in December (UTC+11)
      expect(new Date('2026-12-20T05:12:31Z').getHours()).toBe(16);
      expect(relativeTime('2026-12-20T05:12:31Z', new Date('2026-12-21T16:00:00Z'))).toBe('2 days ago');
      expect(relativeTime('2026-12-20T05:12:31Z', new Date('2026-12-21T17:12:31Z'))).toBe('2 days ago');
      // 21 Dec 2 pm Melbourne seen on 22 Dec 1 pm: 23 hours, on the date before
      expect(relativeTime('2026-12-21T03:00:00Z', new Date('2026-12-22T02:00:00Z'))).toBe('23 h ago');
      // 21 Dec 1 am Melbourne seen on 22 Dec 11 pm: 46 hours, still the date before
      expect(relativeTime('2026-12-20T14:00:00Z', new Date('2026-12-22T12:00:00Z'))).toBe('yesterday');
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });

  it('durationLabel', () => {
    expect(durationLabel(null, null, NOW)).toBe('-');
    expect(durationLabel('2026-12-20T03:14:48.000Z', null, NOW)).toBe('12 s');
    expect(durationLabel('2026-12-20T03:10:00.000Z', '2026-12-20T03:12:00.000Z')).toBe('2 min');
    expect(durationLabel('2026-12-20T03:10:00.000Z', '2026-12-20T03:11:04.000Z')).toBe('1 min 4 s');
    expect(durationLabel('x', 'y')).toBe('-');
  });
});

describe('links', () => {
  it('siteUrl prefixes site-relative paths and leaves absolute ones', () => {
    expect(siteUrl('https://example.atlassian.net', '/browse/ITS')).toBe('https://example.atlassian.net/browse/ITS');
    expect(siteUrl('https://example.atlassian.net/', 'browse/ITS')).toBe('https://example.atlassian.net/browse/ITS');
    expect(siteUrl(null, '/browse/ITS')).toBeNull();
    expect(siteUrl(null, 'https://example.com/x')).toBe('https://example.com/x');
    expect(siteUrl('https://example.atlassian.net', null)).toBeNull();
  });

  it('wantsFixture only for fixture=1', () => {
    expect(wantsFixture('?fixture=1')).toBe(true);
    expect(wantsFixture('?a=b&fixture=1&c=d')).toBe(true);
    expect(wantsFixture('?fixture=10')).toBe(false);
    expect(wantsFixture('?xfixture=1')).toBe(false);
    expect(wantsFixture('')).toBe(false);
  });

  it('asAnswer accepts only the Answer shape', () => {
    expect(asAnswer({ ok: true, value: 1 })).toEqual({ ok: true, value: 1 });
    expect(asAnswer({ body: { ok: true, value: 2 }, metadata: {} })).toEqual({ ok: true, value: 2 });
    expect(asAnswer({ ok: false, error: { code: 'X', message: 'y' } })).toEqual({ ok: false, error: { code: 'X', message: 'y' } });
    expect(asAnswer({ ok: false, error: {} })).toEqual({ ok: false, error: { code: 'UNKNOWN', message: expect.any(String) } });
    expect(asAnswer(undefined).ok).toBe(false);
    expect(asAnswer({ message: 'host error' })).toEqual({ ok: false, error: { code: 'BAD_ANSWER', message: expect.any(String) } });
  });
});

describe('fields table', () => {
  const rows = [
    summary('customfield_2', 'Severity', 5, { typeKey: 'x:select', lastUsedType: 'TRACKED', lastUsedAt: '2026-12-19T00:00:00.000Z' }),
    summary('customfield_1', 'Customer impact', 5, { lastUsedType: 'TRACKED', lastUsedAt: '2026-12-01T00:00:00.000Z' }),
    summary('customfield_3', 'Legacy region', 0, { lastUsedType: 'NOT_TRACKED' }),
  ];

  it('filterFields matches name, id and type, case-insensitively', () => {
    expect(filterFields(rows, 'sev').map((r) => r.field.name)).toEqual(['Severity']);
    expect(filterFields(rows, 'customfield_3').map((r) => r.field.name)).toEqual(['Legacy region']);
    expect(filterFields(rows, 'select list').map((r) => r.field.name)).toEqual(['Severity']);
    expect(filterFields(rows, '  ')).toHaveLength(3);
  });

  it('sortFields by dependents (ties by name), by name, by least recently used', () => {
    expect(sortFields(rows, 'dependents').map((r) => r.field.name)).toEqual(['Customer impact', 'Severity', 'Legacy region']);
    expect(sortFields(rows, 'name').map((r) => r.field.name)).toEqual(['Customer impact', 'Legacy region', 'Severity']);
    expect(sortFields(rows, 'lastUsed').map((r) => r.field.name)).toEqual(['Legacy region', 'Customer impact', 'Severity']);
  });
});

describe('crawl trace and coverage', () => {
  function status(): CrawlStatus {
    const stages = emptySnapshot('r1', '2026-12-20T03:00:00.000Z').stages;
    stages.projects = { ...stages.projects, status: 'done', startedAt: '2026-12-20T03:00:01.000Z', finishedAt: '2026-12-20T03:00:02.000Z', count: 4, calls: 1 };
    stages.fields = { ...stages.fields, status: 'done', startedAt: '2026-12-20T03:00:02.000Z', finishedAt: '2026-12-20T03:00:05.000Z', count: 9, calls: 2, warnings: ['2 fields have no searcher'] };
    stages.contexts = { ...stages.contexts, status: 'running', startedAt: '2026-12-20T03:00:05.000Z', count: 3, calls: 7 };
    return { runId: 'r1', startedAt: '2026-12-20T03:00:00.000Z', finishedAt: null, state: 'running', stages, lastEventAt: '2026-12-20T03:00:05.000Z' };
  }

  it('traceLines: the run, each non-pending stage in order, warnings, newest at the bottom', () => {
    const lines = traceLines(status(), null);
    expect(lines.map((l) => l.text)).toEqual([
      'run r1 queued',
      'Projects: done, 4 records in 1 call (1 s)',
      'Custom fields: done, 9 records in 2 calls (3 s)',
      'Custom fields: 2 fields have no searcher',
      'Field contexts: reading\u2026 7 calls so far, 3 records',
    ]);
    expect(lines.map((l) => l.kind)).toEqual(['run', 'stage', 'stage', 'warning', 'stage']);
    expect(lines[4]?.status).toBe('running');
    expect(traceLines(null, null)).toEqual([]);
  });

  it('traceLines: a run waiting on the site\'s share before its next stage starts shows the wait as its last line', () => {
    const st = status();
    st.stages.contexts = { ...st.stages.contexts, status: 'done', finishedAt: '2026-12-20T03:00:09.000Z' };
    const line = 'screens: waiting: this site\u2019s share of Jira\u2019s hourly limit on this app\u2019s calls is used up (15,000 points this hour); the crawl starts this stage after 04:01 UTC';
    st.stages.screens = { ...st.stages.screens, warnings: [line] };
    st.lastEventAt = '2026-12-20T03:00:09.500Z';
    const lines = traceLines(st, null);
    expect(lines.at(-1)).toEqual({ at: '2026-12-20T03:00:09.500Z', stage: 'screens', kind: 'warning', status: 'pending', text: `Screens: ${line.slice('screens: '.length)}` });
    // a pending stage's other lines stay out, and a run that has ended shows no wait
    st.stages.screens.warnings = ['screens: something else'];
    expect(traceLines(st, null).some((l) => l.stage === 'screens')).toBe(false);
    st.stages.screens.warnings = [line];
    expect(traceLines({ ...st, state: 'failed', finishedAt: '2026-12-20T03:01:00.000Z' }, null).some((l) => l.stage === 'screens')).toBe(false);
  });

  it('traceLines: a finished or failed run ends with its line', () => {
    const done = { ...status(), state: 'done' as const, finishedAt: '2026-12-20T03:01:00.000Z' };
    expect(traceLines(done, 'r1').at(-1)?.text).toBe('run r1 finished; snapshot stored');
    const failed = { ...status(), state: 'failed' as const, finishedAt: '2026-12-20T03:01:00.000Z' };
    failed.stages.contexts = { ...failed.stages.contexts, status: 'failed', error: 'Jira answered 500' };
    const lines = traceLines(failed, 'r0');
    expect(lines.find((l) => l.kind === 'error')?.text).toBe('Field contexts: failed (Jira answered 500)');
    expect(lines.at(-1)?.text).toBe('run r1 failed; the earlier snapshot stays');
  });

  it('a failed run\'s last line says an earlier snapshot stays only when crawl.status names one', () => {
    const failed = { ...status(), state: 'failed' as const, finishedAt: '2026-12-20T03:01:00.000Z' };
    // the first crawl of a site failed: nothing is stored, so nothing stays
    expect(traceLines(failed, null).at(-1)?.text).toBe('run r1 failed; no snapshot is stored yet. Start a new crawl');
    expect(traceLines(failed, null).some((l) => l.text.includes('earlier snapshot'))).toBe(false);
    expect(traceLines(failed, 'r0').at(-1)?.text).toBe('run r1 failed; the earlier snapshot stays');
    expect(failedRunOutcome('r1', null)).toBe('no snapshot is stored yet. Start a new crawl.');
    expect(failedRunOutcome('r1', 'r0')).toBe('the earlier snapshot stays.');
    expect(failedRunOutcome('r1', 'r1')).toBe('the stored snapshot is from this run.');
  });

  it('a stage skipped because the site runs the other field model is shown as normal, not as a gap', () => {
    const st = status();
    st.stages.fieldSchemes = { ...st.stages.fieldSchemes, status: 'done', startedAt: '2026-12-20T03:00:05.000Z', finishedAt: '2026-12-20T03:00:06.000Z', count: 3, calls: 20 };
    st.stages.fieldConfigs = { ...st.stages.fieldConfigs, status: 'skipped', startedAt: '2026-12-20T03:00:06.000Z', finishedAt: '2026-12-20T03:00:07.000Z', calls: 1, warnings: ["fieldConfigs: not used on this site; it runs Jira's field schemes (read by fieldSchemes)."] };
    expect(isModelSkip(st.stages.fieldConfigs)).toBe(true);
    expect(isModelSkip({ ...st.stages.boards, status: 'skipped', warnings: ['boards: 403 on first call /rest/agile/1.0/board; no Jira Software'] })).toBe(false);
    expect(isModelSkip({ ...st.stages.fieldSchemes, status: 'skipped', warnings: ['fieldSchemes: 404 on first call /rest/api/3/config/fieldschemes; this site still uses field configurations'] })).toBe(true);
    expect(isModelSkip({ ...st.stages.fieldSchemes, status: 'skipped', warnings: ['fieldSchemes: 403 on first call /rest/api/3/config/fieldschemes'] })).toBe(false);
    expect(modelSkipNote(st.stages.fieldConfigs, st.stages.fieldSchemes)).toBe('Not used on this site: it uses field schemes, which the previous stage read. Jira no longer applies field configurations here.');
    expect(modelSkipNote(st.stages.fieldSchemes, st.stages.fieldSchemes)).toBe('Not used on this site: it still uses field configurations, which the next stage reads.');

    const lines = traceLines(st, null);
    const fc = lines.filter((l) => l.stage === 'fieldConfigs');
    expect(fc).toHaveLength(1);
    expect(fc[0]).toMatchObject({ kind: 'stage', status: 'skipped', text: 'Field configurations: not used on this site: it uses field schemes, which the previous stage read. Jira no longer applies field configurations here.' });
    expect(lines.some((l) => l.text === 'Field schemes: done, 3 records in 20 calls (1 s)')).toBe(true);

    const cov = { runId: 'r1', asOf: 'x', stages: Object.values(st.stages), automation: null, notCovered: [] };
    expect(fieldModelOfCoverage(cov)).toBe('fieldSchemes');
    expect(fieldModelOfCoverage(null)).toBe('unknown');
  });

  it('a Field configurations skip after a failed Field schemes stage never says the field schemes were read', () => {
    const st = status();
    st.stages.fieldSchemes = { ...st.stages.fieldSchemes, status: 'failed', startedAt: '2026-12-20T03:00:05.000Z', finishedAt: '2026-12-20T03:00:08.000Z', calls: 10, error: 'Jira answered 503 on /rest/api/3/config/fieldschemes/36/fields' };
    st.stages.fieldConfigs = { ...st.stages.fieldConfigs, status: 'skipped', startedAt: '2026-12-20T03:00:08.000Z', finishedAt: '2026-12-20T03:00:08.000Z', calls: 1, warnings: ["fieldConfigs: not used on this site; it runs Jira's field schemes (read by fieldSchemes)."] };
    const unread = 'Not used on this site: it runs Jira’s field schemes, but the Field schemes stage did not finish, so they were not read.';
    expect(modelSkipNote(st.stages.fieldConfigs, st.stages.fieldSchemes)).toBe(unread);
    for (const status of ['skipped', 'running', 'pending'] as const) expect(modelSkipNote(st.stages.fieldConfigs, { status })).toBe(unread);
    const fc = traceLines(st, null).filter((l) => l.stage === 'fieldConfigs');
    expect(fc).toHaveLength(1);
    expect(fc[0]?.text).toBe('Field configurations: not used on this site: it runs Jira’s field schemes, but the Field schemes stage did not finish, so they were not read.');
    expect(traceLines(st, null).some((l) => /previous stage read/.test(l.text))).toBe(false);
  });

  it('notCoveredLines: without a snapshot everything is never-read; with one, the engine\'s own lines with dates in words', () => {
    expect(notCoveredLines(null)).toEqual([...NEVER_READ]);
    const cov = {
      runId: 'r1', asOf: 'x', stages: Object.values(status().stages), automation: { importedAt: '2026-12-19T12:00:00.000Z', ruleCount: 7 },
      notCovered: ['Boards were not read: 403', 'Automation rules: from the export imported 2026-12-19T12:00:00.000Z, 7 rules'],
    };
    const lines = notCoveredLines(cov);
    expect(lines[0]).toBe('Boards were not read: 403');
    expect(lines[1]).toBe(`Automation rules: from the export imported ${formatDateTime('2026-12-19T12:00:00.000Z')}, 7 rules`);
    expect(lines).toHaveLength(2);
  });
});

describe('selector options from a report', () => {
  const report: ImpactReport = {
    fieldId: 'customfield_10031',
    fieldName: 'Severity',
    change: { kind: 'delete' },
    asOf: 'x',
    totals: { BREAKS: 0, MAY_CHANGE: 0, COSMETIC: 0, NONE: 0 },
    headline: '',
    notCovered: [],
    groups: [
      {
        area: 'screens',
        title: 'Screens',
        items: [
          { effect: 'COSMETIC', area: 'screens', rule: 'F-09', objectKind: 'screen', objectId: '10100', objectName: 'ITS: Incident screen', projectKeys: ['ITS'], what: '', summary: '', consequence: '', link: null, evidence: null },
          { effect: 'COSMETIC', area: 'screens', rule: 'F-09', objectKind: 'screen', objectId: '10100', objectName: 'dup', projectKeys: ['ITS'], what: '', summary: '', consequence: '', link: null, evidence: null },
          { effect: 'COSMETIC', area: 'screens', rule: 'F-09', objectKind: 'screen', objectId: '10101', objectName: 'APPS: Default screen', projectKeys: ['APPS', 'PAPI'], what: '', summary: '', consequence: '', link: null, evidence: null },
        ],
      },
      {
        area: 'contexts',
        title: 'Contexts',
        items: [
          { effect: 'COSMETIC', area: 'contexts', rule: 'F-10', objectKind: 'context', objectId: '11031', objectName: 'ctx', projectKeys: ['ITS', 'APPS', 'PAPI'], what: '', summary: '', consequence: '', link: null, evidence: 'global=false; projects=10000,10001,10002; issueTypes=any' },
        ],
      },
    ],
  };

  it('optionsFromReport dedupes by id in report order', () => {
    expect(optionsFromReport(report, 'screen')).toEqual([
      { id: '10100', name: 'ITS: Incident screen' },
      { id: '10101', name: 'APPS: Default screen' },
    ]);
    expect(optionsFromReport(report, 'fieldConfig')).toEqual([]);
    expect(optionsFromReport(null, 'screen')).toEqual([]);
  });

  it('projectOptionsFromReport pairs context evidence ids with keys, sorted by key', () => {
    expect(projectOptionsFromReport(report)).toEqual([
      { id: '10001', key: 'APPS' },
      { id: '10000', key: 'ITS' },
      { id: '10002', key: 'PAPI' },
    ]);
  });

  it('projectOptionsFromReport prefers project rows and gives up on global contexts', () => {
    const withProjects: ImpactReport = {
      ...report,
      groups: [
        ...report.groups,
        { area: 'data', title: 'Projects', items: [{ effect: 'BREAKS', area: 'data', rule: 'F-01', objectKind: 'project', objectId: '10003', objectName: 'PDASH (Partner Dashboard)', projectKeys: ['PDASH'], what: '', summary: '', consequence: '', link: null, evidence: null }] },
      ],
    };
    expect(projectOptionsFromReport(withProjects)).toEqual([{ id: '10003', key: 'PDASH' }]);
    const global: ImpactReport = { ...report, groups: [{ area: 'contexts', title: 'Contexts', items: [{ ...report.groups[1]!.items[0]!, evidence: 'global=true; projects=-; issueTypes=any' }] }] };
    expect(projectOptionsFromReport(global)).toEqual([]);
  });
});

describe('helpers', () => {
  it('readableDates writes the ISO instant in the Not covered automation line as the Overview does', () => {
    const line = 'Automation rules: from the export imported 2026-12-20T05:20:00.000Z, 1 rule';
    const out = readableDates(line);
    expect(out).toBe(`Automation rules: from the export imported ${formatDateTime('2026-12-20T05:20:00.000Z')}, 1 rule`);
    expect(out).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
    expect(readableDates('No date here: cf[10114] and 2026-12-20 stay.')).toBe('No date here: cf[10114] and 2026-12-20 stay.');
  });

  it('reachCountLabel counts projects without naming contexts or field schemes', () => {
    expect(reachCountLabel(-1)).toBe('All projects');
    expect(reachCountLabel(0)).toBe('No projects');
    expect(reachCountLabel(1)).toBe('1 project');
    expect(reachCountLabel(2)).toBe('2 projects');
  });

  it('andList joins chip labels', () => {
    expect(andList([])).toBe('');
    expect(andList(['Remove from screen'])).toBe('Remove from screen');
    expect(andList(['A', 'B', 'C'])).toBe('A, B and C');
  });

  it('crawl-local summary: a scheme that does not hold the field gets no "no REMOVE" / "no CHANGE_REQUIRED" note', () => {
    const base = { id: '1', name: 'Default Field Scheme', isDefault: true, projectKeys: ['PDASH', 'PAPI'], isRequired: null, workTypeIds: [], canRemove: false, canChangeRequired: false };
    expect(fieldSchemeSummary({ ...base, holdsField: false })).toBe('Default Field Scheme (1; PDASH, PAPI; does not hold it)');
    expect(fieldSchemeSummary({ ...base, holdsField: true, isRequired: false })).toBe('Default Field Scheme (1; PDASH, PAPI; holds it, optional; no REMOVE; no CHANGE_REQUIRED)');
    expect(fieldSchemeSummary({ ...base, holdsField: true, isRequired: true, canRemove: true, canChangeRequired: true })).toBe('Default Field Scheme (1; PDASH, PAPI; holds it, required)');
  });
});

describe('integration', () => {
  it('countsSummary words the fieldConfigs slot by the field model (field schemes on a field-schemes site)', () => {
    const counts = { screens: 1, fieldConfigs: 2, workflowRules: 0, filters: 1, boards: 0, requestTypes: 0, automationRules: 0 };
    expect(countsSummary(counts, 'fieldSchemes')).toBe('1 screen · 2 field schemes · 1 filter');
    expect(countsSummary({ ...counts, fieldConfigs: 1 }, 'fieldSchemes')).toBe('1 screen · 1 field scheme · 1 filter');
    expect(countsSummary(counts, 'fieldConfigurations')).toBe('1 screen · 2 field configurations · 1 filter');
    expect(countsSummary(counts, 'unknown')).toBe('1 screen · 2 field configurations · 1 filter');
    expect(countsSummary(counts)).toBe('1 screen · 2 field configurations · 1 filter');
    expect(countsSummary(counts, null)).toBe('1 screen · 2 field schemes or configurations · 1 filter');
  });
});

// ---------- Overview Not covered, link reasons, type words, header version ----------

const LIVE_SNAPSHOT = fileURLToPath(new URL('../../scripts/out/live/snapshot.json', import.meta.url));
const LIVE_COVERAGE = fileURLToPath(new URL('../../scripts/out/live/coverage.json', import.meta.url));

describe('Overview Not covered, link reasons, type words, header version', () => {
  it('Overview Not covered is the reports\' list: no info warning, no repeated stage name (fixture snapshot)', () => {
    const snap = fixtureSnapshot();
    snap.stages.fieldSchemes.warnings = ['fieldSchemes: 2 custom fields are in no field scheme and are available in no company-managed project'];
    const cov = coverageOf(snap);
    expect(cov.notCovered).toEqual(notCovered(snap));
    const lines = notCoveredLines(cov);
    expect(lines.some((l) => l.includes('in no field scheme'))).toBe(false);
    expect(lines.some((l) => /^[A-Z][a-z ]+: [a-zA-Z]+: /.test(l) && l.includes('fieldSchemes:'))).toBe(false);
    // every line of the Overview is on a report, with its dates in words
    const report = impactOf(snap, FX_FIELD.severity, { kind: 'delete' });
    expect(lines).toEqual(report.notCovered.slice(0, lines.length).map(readableDates));
    expect(lines.some((l) => l.startsWith('JSM queues and SLAs'))).toBe(true);
    // a stage gap still shows, as the engine words it
    snap.stages.requestTypes.warnings = ['requestTypes: no service desk of project ITS is visible to the app'];
    expect(notCoveredLines(coverageOf(snap)).some((l) => l.startsWith('Request types: partly read: no service desk of project ITS'))).toBe(true);
  });

  it.skipIf(!existsSync(LIVE_SNAPSHOT) || !existsSync(LIVE_COVERAGE))('Overview Not covered and Activity on the live crawl: the reports\' 8 lines, the info warning only in the trace, once named', () => {
    const live = JSON.parse(readFileSync(LIVE_SNAPSHOT, 'utf8')) as Snapshot;
    const lines = notCoveredLines(coverageOf(live));
    expect(lines).toEqual(notCovered(live).map(readableDates));
    expect(lines.some((l) => l.includes('in no field scheme'))).toBe(false);
    expect(lines.some((l) => l.includes('fieldSchemes:'))).toBe(false);
    const cov = JSON.parse(readFileSync(LIVE_COVERAGE, 'utf8')) as { runId: string; asOf: string; stages: StageMeta[] };
    const status = { runId: cov.runId, startedAt: cov.asOf, finishedAt: cov.asOf, state: 'done' as const, stages: Object.fromEntries(cov.stages.map((s) => [s.stage, s])) as CrawlStatus['stages'], lastEventAt: cov.asOf };
    const trace = traceLines(status, status.runId).map((l) => l.text);
    // The line now names the fields (up to 3, then "and N more")
    expect(trace).toContain('Field schemes: 2 custom fields are in no field scheme and are available in no company-managed project: Design (customfield_10040), Vulnerability (customfield_10041)');
    expect(trace.some((t) => /: (projects|fields|contexts|screens|fieldSchemes|fieldConfigs|workflows|filters|boards|requestTypes): /.test(t))).toBe(false);
    expect(warningText('fieldSchemes', 'fieldSchemes: x')).toBe('x');
    expect(warningText('fieldSchemes', 'boards: x')).toBe('boards: x');
  });

  it('a row with no Jira address says so; only a row with an address and no site URL blames the site URL', () => {
    expect(noLinkReason('https://quillbrook.example.com', null)).toBe('No link: this app has no Jira address for this object.');
    expect(noLinkReason(null, null)).toBe('No link: this app has no Jira address for this object.');
  });

  it('an issue-search address longer than Jira opens is not offered: openableUrl gives null and noLinkReason says the JQL is under Details', () => {
    const base = 'https://example.atlassian.net';
    const keys = (n: number) => Array.from({ length: n }, (_, i) => `K${String(i).padStart(3, '0')}`.replace(/\d/g, (d) => String.fromCharCode(65 + Number(d))));
    const linkOf = (n: number) => `/issues/?jql=${encodeURIComponent(`project in (${keys(n).join(', ')}) AND cf[10114] is EMPTY`)}`;
    // 700 keys: 7,059 characters bare, which Jira opened (a read-only probe on the test site, 22 Dec 2026)
    const ok = linkOf(700);
    expect(openableUrl(base, ok)).toBe(`${base}${ok}`);
    expect(linkTooLong(base, ok)).toBe(false);
    // 820 keys: over 8,000 characters, past the 8,191-8,196 limit at which Jira answered 414 once the base is added
    const long = linkOf(820);
    expect(`${base}${long}`.length).toBeGreaterThan(MAX_OPEN_URL_LENGTH);
    expect(openableUrl(base, long)).toBeNull();
    expect(linkTooLong(base, long)).toBe(true);
    expect(noLinkReason(base, long)).toBe('No link: this search is too long for one Jira address. Its JQL is under Details.');
    // a long address that is not an issue search says only that it is too long
    expect(noLinkReason(base, `/browse/${'X'.repeat(8100)}`)).toBe('No link: the Jira address is too long to open.');
    // an address within the cap at the cap exactly opens
    const edge = `/x?q=${'a'.repeat(MAX_OPEN_URL_LENGTH - base.length - 5)}`;
    expect(`${base}${edge}`.length).toBe(MAX_OPEN_URL_LENGTH);
    expect(openableUrl(base, edge)).toBe(`${base}${edge}`);
    // without a base URL the reason stays the site-URL one
    expect(openableUrl(null, long)).toBeNull();
    expect(noLinkReason(null, long)).toBe('No link: the site URL could not be read. Try again from the page header.');
    expect(noLinkReason(null, '/browse/ITS')).toBe('No link: the site URL could not be read. Try again from the page header.');
    // "still being read" only while site.info is under way
    expect(noLinkReason(null, '/browse/ITS', true)).toBe('No link: the site URL is still being read.');
  });

  it.skipIf(!existsSync(LIVE_SNAPSHOT))('the Fields list names every live field type in words, none as a raw key', () => {
    const live = JSON.parse(readFileSync(LIVE_SNAPSHOT, 'utf8')) as Snapshot;
    const raw = live.fields.filter((f) => f.typeKey && fieldTypeLabel(f).startsWith('Other type'));
    expect(raw.map((f) => `${f.name}: ${f.typeKey}`)).toEqual([]);
    const by = (tail: string) => fieldTypeLabel({ typeKey: `x:${tail}`, schemaType: null });
    expect(by('sd-sla-field')).toBe('SLA');
    expect(by('gh-epic-link')).toBe('Epic link');
    expect(fieldTypeLabel({ typeKey: 'read-only-string-issue-field', schemaType: 'string' })).toBe('Read-only text');
  });

  it('the header shows a version only when it looks like one', () => {
    expect(versionLabel('2.1.0')).toBe('v2.1.0');
    expect(versionLabel('fixture')).toBeNull();
    expect(versionLabel(null)).toBeNull();
  });
});



describe('stage explainer wording', () => {
  it('the requestTypes stage says it reads the desks the app can see and request forms, and that a request type in no group is not on the portal', () => {
    const line = STAGE_EXPLAINER.requestTypes;
    expect(line).toBe(
      'Reads the request types of each service desk the app can see, and which custom fields sit on each request form (visible, required or hidden), with its work type and request type groups (a request type in no group is not on the customer portal). Jira shows hidden form fields and restricted request types only to a desk administrator, so on a desk where the app is only an agent they are not read. To read them, give the app a project role that has the Administer projects permission on the desk’s project (being an agent there is not enough).',
    );
    // request types 38 and 39 on the dev site are in no group, so their forms are not on the portal
    expect(line).not.toMatch(/portal form/);
    expect(line).not.toMatch(/every service desk/);
  });

  it('the requestTypes stage says hidden form fields and restricted request types are read only where the app administers the desk (the JSM API shows them only to a desk administrator)', () => {
    expect(STAGE_EXPLAINER.requestTypes).toContain('Jira shows hidden form fields and restricted request types only to a desk administrator, so on a desk where the app is only an agent they are not read.');
  });
});

// Report text helpers for the impact rows
describe('report text', () => {
  it('inlineCodeParts splits backticked operators into code parts and leaves unbalanced text as written', () => {
    expect(inlineCodeParts('a `~` clause by cf[N]; on fields in the trash every clause matched no issue, `is EMPTY` included')).toEqual([
      { code: false, text: 'a ' },
      { code: true, text: '~' },
      { code: false, text: ' clause by cf[N]; on fields in the trash every clause matched no issue, ' },
      { code: true, text: 'is EMPTY' },
      { code: false, text: ' included' },
    ]);
    expect(inlineCodeParts('`is not EMPTY`')).toEqual([{ code: true, text: 'is not EMPTY' }]);
    expect(inlineCodeParts('no operators here')).toEqual([{ code: false, text: 'no operators here' }]);
    // an odd backtick is not markup: shown as written
    expect(inlineCodeParts('filter "it`s"')).toEqual([{ code: false, text: 'filter "it`s"' }]);
    expect(inlineCodeParts('')).toEqual([{ code: false, text: '' }]);
  });

  it('withWorkTypeNames names a request type\u2019s work type with its id after it, and leaves unknown ids and named ones as written', () => {
    const names = new Map([['10049', 'Submit a request or incident'], ['10050', 'Ask a question']]);
    expect(withWorkTypeNames('portal form: not on it; work type 10050', names)).toBe('portal form: not on it; work type "Ask a question" (10050)');
    expect(withWorkTypeNames('request form: not on it; work type 10049; no request type group', names)).toBe(
      'request form: not on it; work type "Submit a request or incident" (10049); no request type group',
    );
    expect(withWorkTypeNames('request form: not on it; work type 10051', names)).toBe('request form: not on it; work type 10051');
    // already named (the engine may write the name itself): unchanged, never named twice
    expect(withWorkTypeNames('portal form: not on it; work type "Ask a question" (10050)', names)).toBe('portal form: not on it; work type "Ask a question" (10050)');
    expect(withWorkTypeNames('required=true; workTypes=10049,10050', names)).toBe('required=true; workTypes=10049,10050');
    expect(withWorkTypeNames('work type 100500', names)).toBe('work type 100500');
  });
});

// The stored-values BREAKS rows ("Issues may hold values") carry no evidence of their own; their
// Details shows the issue search behind their Open link instead, so no BREAKS row opens on its consequence alone.
describe('searchOfLink, the issue search behind a row link', () => {
  it('searchOfLink reads the JQL of an /issues/?jql= link and nothing else', () => {
    expect(searchOfLink(`/issues/?jql=${encodeURIComponent('cf[10114] is not EMPTY')}`)).toBe('cf[10114] is not EMPTY');
    expect(searchOfLink(`/issues/?jql=${encodeURIComponent('project in (APPS) AND issuetype in (10049) AND cf[10114] is not EMPTY')}`))
      .toBe('project in (APPS) AND issuetype in (10049) AND cf[10114] is not EMPTY');
    expect(searchOfLink(null)).toBeNull();
    expect(searchOfLink('/issues/?filter=10052')).toBeNull();
    expect(searchOfLink('/secure/admin/ConfigureCustomField!default.jspa?customFieldId=10114')).toBeNull();
    expect(searchOfLink('/issues/?jql=')).toBeNull();
    expect(searchOfLink('/issues/?jql=%E0%A4%A')).toBeNull();
  });

  it('every BREAKS row of Delete and of Remove from field scheme (whole scheme and each work type) on the fixture has evidence or an issue search behind its link', () => {
    const snap = fixtureSnapshot();
    let checked = 0;
    for (const field of snap.fields) {
      const changes: import('../../src/impact/types').ChangeSpec[] = [{ kind: 'delete' }];
      for (const scheme of snap.fieldSchemes) {
        if (!scheme.fieldIds.includes(field.id)) continue;
        changes.push({ kind: 'removeFromFieldScheme', schemeId: scheme.id });
        const workTypes = new Set(snap.projectWorkTypes.filter((p) => scheme.projectIds.includes(p.projectId)).flatMap((p) => p.workTypeIds));
        for (const wt of workTypes) changes.push({ kind: 'removeFromFieldScheme', schemeId: scheme.id, workTypeIds: [wt] });
      }
      for (const change of changes) {
        let r: ImpactReport;
        try {
          r = impactOf(snap, field.id, change);
        } catch {
          continue; // a change the engine refuses (a locked field) has no rows
        }
        for (const g of r.groups) for (const it of g.items) {
          if (it.effect !== 'BREAKS') continue;
          checked++;
          expect(it.evidence !== null || searchOfLink(it.link) !== null, `${field.name} ${JSON.stringify(change)}: ${it.what}`).toBe(true);
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});

describe('reportTiles counts as the engine headline counts', () => {
  it('the May change tile leaves out the issues-without-a-value rows and equals the headline\'s "N things may change", for every Make required report of the fixture', async () => {
    const { reportTiles } = await import('../../ui/src/format');
    const snap = fixtureSnapshot();
    let withRow = 0;
    for (const field of snap.fields) {
      for (const scheme of snap.fieldSchemes) {
        if (!scheme.fieldIds.includes(field.id)) continue;
        let report: ImpactReport;
        try {
          report = impactOf(snap, field.id, { kind: 'setRequiredInFieldScheme', schemeId: scheme.id, required: true });
        } catch {
          continue;
        }
        const tiles = reportTiles(report);
        const said = /(\d+) things? may change/.exec(report.headline);
        expect(tiles.counts.MAY_CHANGE, report.headline).toBe(said ? Number(said[1]) : 0);
        expect(tiles.counts.BREAKS + tiles.counts.MAY_CHANGE + tiles.counts.COSMETIC + tiles.counts.NONE + tiles.withoutValue).toBe(
          report.totals.BREAKS + report.totals.MAY_CHANGE + report.totals.COSMETIC + report.totals.NONE,
        );
        if (tiles.withoutValue > 0) {
          withRow += 1;
          expect(report.headline).toContain('issues without a value');
        }
      }
    }
    // the reported case: Severity in the ITS scheme, headline 4, engine total 5
    const sev = impactOf(snap, FX_FIELD.severity, { kind: 'setRequiredInFieldScheme', schemeId: '35', required: true });
    expect(reportTiles(sev)).toMatchObject({ counts: { MAY_CHANGE: 4 }, withoutValue: 1 });
    expect(withRow).toBeGreaterThan(0);
  });
});

// The report's Projects column width follows the longest project list in the whole report
describe('keysColumnClass', () => {
  const report = (...lists: string[][]) => ({ groups: [{ items: lists.map((projectKeys) => ({ projectKeys })) }] }) as unknown as Pick<ImpactReport, 'groups'>;
  it('up to 10 characters -> s, up to 32 -> m, longer -> the default', () => {
    expect(keysColumnClass(report([]))).toBe('report--keys-s');
    expect(keysColumnClass(report(['APPS', 'ITS'], ['APPS']))).toBe('report--keys-s');
    expect(keysColumnClass(report(['ABCDEFGHIJ']))).toBe('report--keys-s');
    expect(keysColumnClass(report(['APPS'], ['APPS', 'ITS', 'PAPI', 'PDASH']))).toBe('report--keys-m');
    expect(keysColumnClass(report(['AAAAAAAAAA', 'BBBBBBBBBB', 'CCCCCCCC']))).toBe('report--keys-m');
    expect(keysColumnClass(report(['AAAAAAAAAA', 'BBBBBBBBBB', 'CCCCCCCCCC']))).toBe('');
    // every group counts: the widest list anywhere sets the class
    const two = { groups: [{ items: [{ projectKeys: ['APPS'] }] }, { items: [{ projectKeys: Array.from({ length: 40 }, (_, i) => `P${i}`) }] }] } as unknown as Pick<ImpactReport, 'groups'>;
    expect(keysColumnClass(two)).toBe('');
  });
});

describe('project-key lists and the field scheme picker sentence', () => {
  const sch = (keys: string[]) => ({ id: '1', name: 'Default Field Scheme', isDefault: true, projectKeys: keys, holdsField: true, isRequired: false, workTypeIds: [], canRemove: true, canChangeRequired: true });
  const names = new Map([['10013', 'Task'], ['10049', 'Submit a request or incident']]);

  it('r7.2 projectKeysText: every key up to 8, then the first 8 and "and N more projects" with the full list; "all projects" when told', () => {
    expect(projectKeysText([])).toEqual({ text: '', full: null });
    expect(projectKeysText(['APPS', 'ITS'])).toEqual({ text: 'APPS, ITS', full: null });
    const eight = Array.from({ length: 8 }, (_, i) => `P${i}`);
    expect(projectKeysText(eight)).toEqual({ text: eight.join(', '), full: null });
    expect(projectKeysText([...eight, 'P8'])).toEqual({ text: `${eight.join(', ')} and 1 more project`, full: [...eight, 'P8'].join(', ') });
    const many = Array.from({ length: 152 }, (_, i) => `P${i}`);
    const t = projectKeysText(many);
    expect(t.text).toBe(`${many.slice(0, KEY_LIST_MAX).join(', ')} and 144 more projects`);
    expect(t.full?.split(', ')).toHaveLength(152);
    expect(projectKeysText(many, true)).toEqual({ text: 'all projects', full: many.join(', ') });
  });

  it('r7.2 schemeOptionLabel shortens a long key list, and says "all projects" when the scheme has every live project', () => {
    const many = Array.from({ length: 152 }, (_, i) => `P${i}`);
    const label = schemeOptionLabel(sch(many), 'removeFromFieldScheme', names, [], 154);
    expect(label).toBe(`Default Field Scheme (default) · ${many.slice(0, 8).join(', ')} and 144 more projects · holds it, optional`);
    expect(schemeOptionLabel(sch(many), 'removeFromFieldScheme', names, [], 152)).toBe('Default Field Scheme (default) · all projects · holds it, optional');
    // without the count (an older resolver) it never claims every project
    expect(schemeOptionLabel(sch(['APPS', 'ITS']), 'removeFromFieldScheme', names)).toBe('Default Field Scheme (default) · APPS, ITS · holds it, optional');
    expect(schemeCoversEveryProject(sch(['APPS', 'ITS']), 2)).toBe(true);
    expect(schemeCoversEveryProject(sch(['APPS']), 1)).toBe(false);
    expect(schemeCoversEveryProject(sch(['APPS', 'ITS']), 3)).toBe(false);
    expect(schemeCoversEveryProject(sch(['APPS', 'ITS']), null)).toBe(false);
  });

  it('r7.2 schemeChangeSentence names the work types the change names, quoted and joined with "and"', () => {
    expect(schemeChangeSentence('removeFromFieldScheme', true, [], names)).toBe('The change takes it out of the scheme.');
    expect(schemeChangeSentence('removeFromFieldScheme', true, ['10013'], names)).toBe('The change takes it out of the scheme for \u201cTask\u201d.');
    expect(schemeChangeSentence('setRequiredInFieldScheme', true, undefined, names)).toBe('The change makes it required there.');
    expect(schemeChangeSentence('setRequiredInFieldScheme', false, [], names)).toBe('The change makes it optional there.');
    expect(schemeChangeSentence('setRequiredInFieldScheme', true, ['10013', '10049'], names)).toBe('The change makes it required there for \u201cSubmit a request or incident\u201d and \u201cTask\u201d.');
  });
});

// The report's Projects cell printed every key, so on a site with 150
// more projects a row reaching them all was about 1,500 px tall. The cell now shortens its list as the rest of the page.
describe('report row project keys', () => {
  const live = Array.from({ length: 154 }, (_, i) => `P${String(i).padStart(3, '0')}`);
  it('r7.3 keysCoverEveryProject: exact, every live key must be in the row; unknown or a single live project is never "every"', () => {
    expect(keysCoverEveryProject(live, live)).toBe(true);
    expect(keysCoverEveryProject([...live].reverse(), live)).toBe(true);
    expect(keysCoverEveryProject(live.slice(1), live)).toBe(false);
    // a key the snapshot does not know (a project id with no key) never stands in for a live project
    expect(keysCoverEveryProject([...live.slice(1), '20099'], live)).toBe(false);
    expect(keysCoverEveryProject(live, null)).toBe(false);
    expect(keysCoverEveryProject(live, undefined)).toBe(false);
    expect(keysCoverEveryProject(['APPS'], ['APPS'])).toBe(false);
    expect(keysCoverEveryProject(['APPS', 'ITS'], ['APPS', 'ITS'])).toBe(true);
  });

  it('r7.3 rowKeysText: "all projects" for every live project, the first 8 and "and N more projects" otherwise, every key in full', () => {
    expect(rowKeysText(live, live)).toEqual({ text: 'all projects', full: live.join(', ') });
    const most = live.slice(2);
    expect(rowKeysText(most, live)).toEqual({ text: `${most.slice(0, KEY_LIST_MAX).join(', ')} and 144 more projects`, full: most.join(', ') });
    // the live list not known yet: shortened, never "all projects"
    expect(rowKeysText(live).text).toBe(`${live.slice(0, KEY_LIST_MAX).join(', ')} and 146 more projects`);
    expect(rowKeysText(['APPS', 'ITS'], live)).toEqual({ text: 'APPS, ITS', full: null });
    expect(rowKeysText([], live)).toEqual({ text: '', full: null });
  });

  it('r7.3 keysColumnClass measures the text the cell shows: "all projects" fits the 10em column, a shortened long list the 12em one', () => {
    const report = (...lists: string[][]) => ({ groups: [{ items: lists.map((projectKeys) => ({ projectKeys })) }] }) as unknown as Pick<ImpactReport, 'groups'>;
    expect(keysColumnClass(report(live, ['APPS']), live)).toBe('report--keys-m');
    expect(keysColumnClass(report(live, live.slice(1)), live)).toBe('');
    // unchanged for short lists
    expect(keysColumnClass(report(['APPS', 'ITS']), live)).toBe('report--keys-s');
  });
});

describe('workTypeListText: a direction chip names at most WORK_TYPE_LIST_MAX work types', () => {
  it('lists up to three names; past that, the first three and "and N more work types", with every name in `full`', () => {
    expect(WORK_TYPE_LIST_MAX).toBe(3);
    expect(workTypeListText([])).toEqual({ text: '', full: null });
    expect(workTypeListText(['Epic'])).toEqual({ text: 'Epic', full: null });
    expect(workTypeListText(['Epic', 'Story', 'Task'])).toEqual({ text: 'Epic, Story, Task', full: null });
    expect(workTypeListText(['Epic', 'Story', 'Task', 'Bug'])).toEqual({ text: 'Epic, Story, Task and 1 more work type', full: 'Epic, Story, Task, Bug' });
    const many = Array.from({ length: 19 }, (_, i) => `[System] Service request type ${i}`);
    const t = workTypeListText(many);
    expect(t.text).toBe('[System] Service request type 0, [System] Service request type 1, [System] Service request type 2 and 16 more work types');
    expect(t.full).toBe(many.join(', '));
  });
});

describe('field schemes no listed project uses: the Reach cell, the Field page phrase and the scheme chips never say "in no field scheme"', () => {
  it('reachLabel words each reason a field-schemes field reaches no project', () => {
    expect(reachLabel(0, 'fieldSchemes')).toBe('No projects (in no field scheme)');
    expect(reachLabel(0, 'fieldSchemes', 'none')).toBe('No projects (only in field schemes no project uses)');
    expect(reachLabel(0, 'fieldSchemes', 'unseen')).toBe('No projects the app can see (in a field scheme a project the app cannot see uses)');
    expect(reachLabel(0, 'fieldSchemes', 'maybeUnseen')).toBe('No projects the app can see (only in field schemes no project the app can see uses)');
    expect(reachLabel(0, 'fieldSchemes', 'workTypes')).toBe('No projects (its field schemes hold it only for work types their projects do not use)');
    // a reach above 0 and other field models are not touched by the reason
    expect(reachLabel(3, 'fieldSchemes', 'none')).toBe('3 projects (field schemes)');
    expect(reachLabel(0, 'fieldConfigurations', 'none')).toBe('No projects');
  });

  it('idleSchemesPhrase names the schemes and whether a project the app cannot see uses one', async () => {
    const { idleSchemesPhrase } = await import('../../ui/src/format');
    expect(idleSchemesPhrase([])).toBeNull();
    expect(idleSchemesPhrase([{ name: 'Service desk lab field scheme', use: 'none' }])).toBe('only in field scheme “Service desk lab field scheme”, which no project uses, so available in no project');
    expect(idleSchemesPhrase([{ name: 'A', use: 'none' }, { name: 'B', use: 'none' }])).toBe('only in field schemes “A” and “B”, which no project uses, so available in no project');
    expect(idleSchemesPhrase([{ name: 'Lab', use: 'unseen' }])).toBe('only in field scheme “Lab”, which a project the app cannot see uses, so available in no project the app can see');
    expect(idleSchemesPhrase([{ name: 'Lab', use: 'unseen' }, { name: 'Old', use: 'none' }])).toBe(
      'only in field schemes “Lab” and “Old”, which no project the app can see uses (a project the app cannot see uses at least one of them), so available in no project the app can see',
    );
    expect(idleSchemesPhrase([{ name: 'Lab', use: 'maybeUnseen' }])).toBe('only in field scheme “Lab”, which no project the app can see uses (a project the app cannot see may use it), so available in no project the app can see');
    expect(idleSchemesPhrase(['A', 'B', 'C', 'D', 'E'].map((name) => ({ name, use: 'none' as const })))).toBe('only in field schemes “A”, “B”, “C” and 2 more, which no project uses, so available in no project');
  });

  it('idleSchemeUseNote says how a scheme no listed project uses is used', async () => {
    const { idleSchemeUseNote } = await import('../../ui/src/format');
    expect(idleSchemeUseNote('none')).toBe('used by no project');
    expect(idleSchemeUseNote('unseen')).toBe('used by a project the app cannot see');
    expect(idleSchemeUseNote('maybeUnseen')).toBe('a project the app cannot see may use it');
  });

  it('noSchemeReason says only idle schemes hold the field, never that no scheme does', () => {
    const live = [{ id: '36', name: 'Apps', isDefault: false, projectKeys: ['APPS'], holdsField: false, isRequired: null, workTypeIds: [], canRemove: false, canChangeRequired: false }];
    expect(noSchemeReason(live, 'removeFromFieldScheme', [{ name: 'Lab', use: 'none' }])).toBe('Only a field scheme that no project uses holds this field.');
    expect(noSchemeReason([], 'setRequiredInFieldScheme', [{ name: 'Lab', use: 'none' }, { name: 'Old', use: 'none' }])).toBe('Only field schemes that no project uses hold this field.');
    expect(noSchemeReason(live, 'removeFromFieldScheme', [{ name: 'Lab', use: 'unseen' }])).toBe('Only a field scheme that no project the app can see uses holds this field.');
    expect(noSchemeReason(live, 'removeFromFieldScheme')).toBe('No field scheme holds this field.');
    expect(noSchemeReason([], 'removeFromFieldScheme')).toBe('The snapshot lists no field scheme with a live project.');
  });
});

describe('a report the resolver cut to stay under Forge\'s 5 MB answer limit: the notice and the counts', () => {
  it('trimmedNotice counts the rows left out by effect; reportTiles still counts them', async () => {
    const { trimmedNotice, reportTiles } = await import('../../ui/src/format');
    expect(trimmedNotice(undefined)).toBeNull();
    expect(trimmedNotice({ leftOut: { BREAKS: 0, MAY_CHANGE: 0, COSMETIC: 0, NONE: 0 }, budget: 4_500_000 })).toBeNull();
    expect(trimmedNotice({ leftOut: { BREAKS: 2, MAY_CHANGE: 0, COSMETIC: 30, NONE: 1200 }, budget: 4_500_000 })).toBe(
      'This report is too large to send to the page at once (Forge allows 5 MB per answer), so 1,232 rows are not shown: 2 Breaks, 30 Cosmetic, 1,200 Unaffected. The least serious rows were left out first. The counts above include them.',
    );
    const report = impactOf(fixtureSnapshot(), FX_FIELD.severity, { kind: 'delete' });
    const whole = reportTiles(report);
    const firstBreaks = report.groups.flatMap((g) => g.items).find((i) => i.effect === 'BREAKS');
    const cut = { ...report, groups: report.groups.map((g) => ({ ...g, items: g.items.filter((i) => i !== firstBreaks) })), trimmed: { leftOut: { BREAKS: 1, MAY_CHANGE: 0, COSMETIC: 0, NONE: 0 }, budget: 1 } };
    expect(reportTiles(cut)).toEqual(whole);
  });
});

describe('why a field-schemes field reaches no project: noReachReasonOf, reachLabel and noProjectText', () => {
  it('a field only idle schemes hold keeps their use; one a used scheme holds is "workTypes" unless a project the app cannot see uses (or may use) another scheme holding it', () => {
    expect(noReachReasonOf('customfield_1', false, { customfield_1: 'none' }, {})).toBe('none');
    expect(noReachReasonOf('customfield_1', true, {}, {})).toBe('workTypes');
    expect(noReachReasonOf('customfield_1', true, {}, { customfield_1: 'unseen' })).toBe('unseen');
    expect(noReachReasonOf('customfield_1', true, {}, { customfield_1: 'maybeUnseen' })).toBe('workTypesMaybeUnseen');
    expect(noReachReasonOf('customfield_1', false, {}, {})).toBeUndefined();
    expect(reachLabel(0, 'fieldSchemes', 'unseen')).toBe('No projects the app can see (in a field scheme a project the app cannot see uses)');
    expect(reachLabel(0, 'fieldSchemes', 'workTypesMaybeUnseen')).toBe('No projects the app can see (a project the app cannot see may use one of its field schemes)');
  });

  it('noProjectText: "no project the app can see" only when a project the app cannot see uses or may use an idle scheme', () => {
    expect(noProjectText([])).toBe('no project');
    expect(noProjectText([{ name: 'Lab', use: 'none' }])).toBe('no project');
    expect(noProjectText([{ name: 'Lab', use: 'unseen' }])).toBe('no project the app can see');
    expect(noProjectText([{ name: 'Lab', use: 'none' }, { name: 'Old lab', use: 'maybeUnseen' }])).toBe('no project the app can see');
  });
});
