// Integration: a stage that finished 'done' but could not read part of what it found says so in every report's
// "Not covered" list (before, a partial read kept its warnings only on the Overview).
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { PARTLY_READ_SHOWN, gapWarnings } from '../../src/impact/text';
import { unseenDeskWarning } from '../../src/crawl/request-types';
import { QF, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

describe('notCovered: a done stage with refused or missing reads is listed as partly read', () => {
  it('names the stage and quotes what was not read, without the stage prefix', () => {
    const s = fs();
    s.stages.requestTypes.warnings.push('requestTypes: 403 on /rest/servicedeskapi/servicedesk/34/requesttype/22/field; the form fields of request type 22 (Ask HR) in HR could not be read, so it is left out');
    s.stages.boards.warnings.push('boards: 403 on /rest/agile/1.0/board/42/project; the projects of board 42 could not be read');
    const r = impactOf(s, QF.severity, { kind: 'delete' });
    expect(r.notCovered).toContain('Request types: partly read: 403 on /rest/servicedeskapi/servicedesk/34/requesttype/22/field; the form fields of request type 22 (Ask HR) in HR could not be read, so it is left out');
    expect(r.notCovered).toContain('Boards: partly read: 403 on /rest/agile/1.0/board/42/project; the projects of board 42 could not be read');
  });

  it('leaves out info warnings that say nothing was missed (the custom fields in no field scheme)', () => {
    const s = fs();
    s.stages.fieldSchemes.warnings.push('fieldSchemes: 2 custom fields are in no field scheme and are available in no company-managed project');
    expect(gapWarnings(s.stages.fieldSchemes)).toEqual([]);
    expect(impactOf(s, QF.severity, { kind: 'delete' }).notCovered.some((l) => l.includes('partly read'))).toBe(false);
  });

  it('a project with no field scheme, or on two, is a gap in the field-schemes read', () => {
    const s = fs();
    s.stages.fieldSchemes.warnings.push('fieldSchemes: project ITS has no field scheme; field availability there is unknown');
    expect(impactOf(s, QF.severity, { kind: 'delete' }).notCovered).toContain('Field schemes: partly read: project ITS has no field scheme; field availability there is unknown');
  });

  it('a service-desk project whose desk the app cannot see is a gap in the request-types read', () => {
    const s = fs();
    s.stages.requestTypes.warnings.push(unseenDeskWarning('HR'));
    expect(gapWarnings(s.stages.requestTypes)).toEqual([unseenDeskWarning('HR')]);
    // the warning's own words (src/crawl/request-types.ts owns them), less its stage prefix
    expect(impactOf(s, QF.severity, { kind: 'delete' }).notCovered).toContain(
      `Request types: partly read: ${unseenDeskWarning('HR').slice('requestTypes: '.length)}`,
    );
  });

  it(`quotes at most ${PARTLY_READ_SHOWN} warnings and counts the rest`, () => {
    const s = fs();
    for (let i = 1; i <= 5; i++) s.stages.contexts.warnings.push(`contexts: 403 on the context list of customfield_1${i}; its contexts could not be read`);
    const line = impactOf(s, QF.severity, { kind: 'delete' }).notCovered.find((l) => l.startsWith('Field contexts: partly read: '));
    expect(line).toBe(
      'Field contexts: partly read: 403 on the context list of customfield_11; its contexts could not be read; 403 on the context list of customfield_12; its contexts could not be read; 403 on the context list of customfield_13; its contexts could not be read; and 2 more (see the crawl status)',
    );
  });
});
