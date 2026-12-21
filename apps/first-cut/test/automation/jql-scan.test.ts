import { describe, expect, it } from 'vitest';
import { scanJql, tokenizeJql } from '../../src/automation/jql-scan';

const names = new Map<string, string>([
  ['severity', 'customfield_10050'],
  ['customer impact', 'customfield_10051'],
  ['story points estimate', 'customfield_10016'],
  ['rank', 'customfield_10019'],
]);
const ids = new Set(names.values());
const hits = (jql: string): string[] => scanJql(jql, names, ids).map((h) => `${h.form}:${h.fieldId}:${h.asWritten}`);

describe('tokenizeJql', () => {
  it('splits quoted strings, cf[N], symbol operators, parens and commas', () => {
    expect(tokenizeJql('project = ITS AND "Customer impact" in (High, "Very high") AND cf[ 10016 ] >= 5 ORDER BY Rank DESC')).toEqual([
      'project', '=', 'ITS', 'AND', '"Customer impact"', 'in', '(', 'High', ',', '"Very high"', ')', 'AND', 'cf[ 10016 ]', '>=', '5', 'ORDER', 'BY', 'Rank', 'DESC',
    ]);
  });
});

describe('scanJql', () => {
  it('finds fields before operators and in ORDER BY, not as values', () => {
    expect(hits('project = ITS AND Severity = "Sev-1" AND resolution = EMPTY')).toEqual(['NAME:customfield_10050:Severity']);
    expect(hits('status = Severity')).toEqual([]);
    expect(hits('cf[10050] is not EMPTY ORDER BY Rank ASC, created DESC')).toEqual(['ID:customfield_10050:cf[10050]', 'NAME:customfield_10019:Rank']);
    expect(hits('"Customer impact" not in (High) AND "story points estimate" > 3')).toEqual(['NAME:customfield_10051:"Customer impact"', 'NAME:customfield_10016:"story points estimate"']);
    expect(hits('Severity was "Sev-1" AND Rank changed')).toEqual(['NAME:customfield_10050:Severity', 'NAME:customfield_10019:Rank']);
  });

  it('handles a leading NOT and parenthesised clauses', () => {
    expect(hits('NOT Severity = "Sev-1"')).toEqual(['NAME:customfield_10050:Severity']);
    expect(hits('(Severity = "Sev-1" OR Severity = "Sev-2") AND project = ITS')).toEqual(['NAME:customfield_10050:Severity']);
    expect(hits('Severity is not EMPTY')).toEqual(['NAME:customfield_10050:Severity']);
  });

  it('ignores unknown names and, when given the known ids, unknown cf[N]', () => {
    expect(hits('Priority = High AND cf[99999] = 1 ORDER BY created')).toEqual([]);
    expect(scanJql('cf[99999] = 1', names).map((h) => h.fieldId)).toEqual(['customfield_99999']);
  });
});
