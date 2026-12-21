// The per-field Options and Values lines of scripts/out/live/summary.md.
import { describe, expect, it } from 'vitest';
import { optionsLine, valuesLine } from '../scripts/crawl-local';

const base = {
  projects: [{ id: '10036', key: 'APPS', name: 'Quillbrook Apps' }, { id: '10039', key: 'ITS', name: 'Quillbrook IT support' }],
  screens: [{ id: '10062', name: 'Quillbrook incident screen' }],
  fieldConfigs: [{ id: '10000', name: 'Default Field Configuration', isDefault: true, isRequired: true, isHidden: false }],
};

describe('summary.md Options and Values lines', () => {
  it('a field-schemes site has no "field configurations" clause on the Options line (the next line lists the field schemes)', () => {
    const line = optionsLine({ ...base, fieldModel: 'fieldSchemes' } as never);
    expect(line).toBe('Options: projects APPS, ITS; screens Quillbrook incident screen (10062).');
    expect(line).not.toContain('field configurations');
  });

  it('a field-configurations site, or one whose model is not known, keeps the field configurations clause', () => {
    for (const fieldModel of ['fieldConfigurations', 'unknown'] as const) {
      expect(optionsLine({ ...base, fieldModel } as never)).toBe('Options: projects APPS, ITS; screens Quillbrook incident screen (10062); field configurations Default Field Configuration (10000, required).');
    }
    expect(optionsLine({ projects: [], screens: [], fieldConfigs: [], fieldModel: 'fieldConfigurations' } as never)).toBe('Options: projects -; screens -; field configurations -.');
  });

  it('the Values line reads as one sentence: the note in lower case inside the bracket, no full stop before it', () => {
    expect(valuesLine({ count: 19, jql: 'cf[10114] is not EMPTY', note: 'Approximate count from the Jira search index, not an exact scan.' })).toBe(
      'Values: 19 (`cf[10114] is not EMPTY`; approximate count from the Jira search index, not an exact scan).',
    );
    expect(valuesLine({ count: null, jql: 'cf[10114] is not EMPTY', note: 'Jira answered without a count.' })).toBe('Values: unknown (`cf[10114] is not EMPTY`; Jira answered without a count).');
    expect(valuesLine({ count: 0, jql: 'cf[10117] is not EMPTY', note: null })).toBe('Values: 0 (`cf[10117] is not EMPTY`).');
  });
});
