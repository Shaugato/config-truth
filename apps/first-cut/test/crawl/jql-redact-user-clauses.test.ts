// The user-typed clauses and user functions of Jira Cloud JQL, as GET /rest/api/3/jql/autocompletedata lists them on
// the test site (21 Dec 2026): clauses typed com.atlassian.jira.user.ApplicationUser are assignee, creator, reporter, voter,
// watcher, worklogAuthor, agentSessions[agent], agentSessions[owner] and two custom user fields; the functions that take
// a user are approver, pendingBy, pendingApprovalBy, updatedBy, componentsLeadByUser, projectsLeadByUser and
// spacesLeadByUser. A display name written in any of them must not reach a stored filter, quick filter or sub-filter.
import { describe, expect, it } from 'vitest';
import { redactJqlUsers } from '../../src/crawl/jql-redact';
import { jqlFieldPositions, tokeniseJql } from '../../src/crawl/jql-refs';

describe('redactJqlUsers: every user clause and user function Jira lists', () => {
  it('replaces display names in worklogAuthor and the agentSessions user clauses', () => {
    const cases: [string, string][] = [
      ['worklogAuthor = "Priya Raman"', 'worklogAuthor = "(user)"'],
      ['worklogAuthor in (Priya, "Bob Jones") AND Severity = "S1 Critical"', 'worklogAuthor in ("(user)", "(user)") AND Severity = "S1 Critical"'],
      ['WORKLOGAUTHOR != Priya ORDER BY created', 'WORKLOGAUTHOR != "(user)" ORDER BY created'],
      ['"agentSessions[agent]" = "Priya Raman"', '"agentSessions[agent]" = "(user)"'],
      ['"agentSessions[owner]" in ("Priya Raman", Bob)', '"agentSessions[owner]" in ("(user)", "(user)")'],
      ['agentSessions[agent] = Priya', 'agentSessions[agent] = "(user)"'],
      // the other spellings Jira reads as agentSessions[agent] (more in jql-bracket-keys.test.ts)
      ['agentSessions["agent"] = "Priya Raman"', 'agentSessions["agent"] = "(user)"'],
      ['agentSessions [agent] = "Priya Raman"', 'agentSessions [agent] = "(user)"'],
      ['agentSessions[ agent ] = "Priya Raman"', 'agentSessions[ agent ] = "(user)"'],
    ];
    for (const [jql, want] of cases) expect(redactJqlUsers(jql)).toBe(want);
  });

  it('replaces the arguments of pendingApprovalBy and spacesLeadByUser', () => {
    expect(redactJqlUsers('issue in pendingApprovalBy("Priya Raman")')).toBe('issue in pendingApprovalBy("(user)")');
    expect(redactJqlUsers('issue in spacesLeadByUser("Priya Raman")')).toBe('issue in spacesLeadByUser("(user)")');
    expect(redactJqlUsers('project in spacesLeadByUser(Priya) AND project in projectsLeadByUser("Bob Jones")'))
      .toBe('project in spacesLeadByUser("(user)") AND project in projectsLeadByUser("(user)")');
    // with no argument (the current user) there is nothing to replace
    expect(redactJqlUsers('project in spacesLeadByUser()')).toBe('project in spacesLeadByUser()');
  });

  it("replaces the value a customer detail is matched on, and keeps the detail's name", () => {
    expect(redactJqlUsers('"Request participants" in customerDetail("Full name", "Priya Raman")'))
      .toBe('"Request participants" in customerDetail("Full name", "(user)")');
    expect(redactJqlUsers('organizations in organizationDetail("Region", "Melbourne")')).toBe('organizations in organizationDetail("Region", "Melbourne")');
  });

  it('keeps the field positions of the redacted text, and is the same when applied twice', () => {
    for (const jql of ['worklogAuthor = "Priya Raman" AND "agentSessions[owner]" = Bob ORDER BY Severity', 'issue in pendingApprovalBy("Priya")']) {
      const once = redactJqlUsers(jql);
      expect(redactJqlUsers(once)).toBe(once);
      const fields = (text: string) => {
        const toks = tokeniseJql(text);
        return [...jqlFieldPositions(toks).keys()].map((i) => toks[i]?.raw);
      };
      expect(fields(once)).toEqual(fields(jql));
    }
  });

  it('still keeps the values of clauses that name no person', () => {
    expect(redactJqlUsers('worklogComment ~ "Priya Raman" AND worklogDate > -7d')).toBe('worklogComment ~ "Priya Raman" AND worklogDate > -7d');
  });
});
