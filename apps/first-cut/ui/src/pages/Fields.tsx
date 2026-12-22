// Fields: every custom field with its dependent counts; search, sort, click through to the Field page. A failed list has
// Try again (a crawl that replaces the snapshot while the list is read answers SNAPSHOT_CHANGED).
import { useMemo, useState } from 'react';
import { Empty, ErrorNotice, Loading } from '../components';
import { companyManagedReachLabel, countsSummary, fieldModelOfCoverage, fieldTypeLabel, filterFields, formatDateTime, lastUsedLabel, noReachReasonOf, outsideReachLabel, plural, reachCountLabel, reachLabel, schemesUnreadOfCoverage, schemesUnreadReachLabel, sortFields, unplacedOutsideReachLabel, unplacedReachLabel } from '../format';
import type { FieldSort, NoReachReason } from '../format';
import type { FieldSummary } from '../../../src/api';
import { useAnswer } from '../hooks';
import type { Transport } from '../transport';
import { contextsReadIn } from '../../../src/resolver-deps';

/** The Reach cell of a field whose contexts the last crawl could not all read. */
export const REACH_NOT_KNOWN = 'Not known (contexts not read)';

export function FieldsPage({ transport, onOpenField }: { transport: Transport; onOpenField: (fieldId: string, fieldName: string) => void }) {
  const list = useAnswer(transport, 'fields.list', {}, 'fields');
  // the field model decides what Reach means: field schemes on field-schemes sites, contexts on the others
  const coverage = useAnswer(transport, 'snapshot.coverage', {}, 'coverage');
  const model = fieldModelOfCoverage(coverage.load.state === 'ok' ? coverage.load.value : null);
  // Reach says what decides it (field schemes or contexts) only once the coverage answer has named the field model.
  // Where contexts decide it, a field whose contexts the crawl could not all read (the contexts stage did not finish, or
  // it warned for this field) has no known reach: the count would be of the contexts read, so the cell says so instead
  // of "No projects". The test is the one field.options contextsKnown uses (contextsReadIn); a global context read
  // still means every project, as on the Field page.
  const contextsMeta = coverage.load.state === 'ok' ? coverage.load.value.stages.find((s) => s.stage === 'contexts') : undefined;
  // a field-schemes site whose field schemes were not read: the contexts tell nothing there, and the engine counts the
  // company-managed projects, where the field may be available
  const schemesUnread = schemesUnreadOfCoverage(coverage.load.state === 'ok' ? coverage.load.value : null);
  // why a field-schemes field reaches no project: only schemes no listed project uses hold it (the answer's
  // idleSchemeUse), or a scheme a project uses holds it only for work types its projects do not use (counts.fieldConfigs
  // counts the schemes with a project that hold it on a field-schemes site), unless a scheme a project the app cannot see
  // uses (or may use) holds it as well (the answer's unseenSchemeUseOfUsedFields): then work types are not the whole reason
  const idleSchemeUse = list.load.value?.idleSchemeUse ?? {};
  const usedToo = list.load.value?.unseenSchemeUseOfUsedFields ?? {};
  const noReachOf = (f: FieldSummary): NoReachReason | undefined => noReachReasonOf(f.field.id, f.counts.fieldConfigs > 0, idleSchemeUse, usedToo);
  // a field in no field scheme a project uses whose availability outside the field schemes is open (its reach is not
  // known), and a field Jira lists in some project outside that project's field scheme (its reach is split, so the field
  // schemes are not credited with those projects)
  const unplaced = list.load.value?.unplacedAvailability ?? {};
  const outsideReach = list.load.value?.outsideSchemeReach ?? {};
  // a field with a global context whose reach leaves out a team-managed project (not on field-schemes sites): its
  // projectReach counts the company-managed projects and the team-managed ones a context lists, never "All projects"
  const teamManaged = list.load.value?.globalContextTeamManaged ?? {};
  const reachText = (f: FieldSummary): string => {
    const fieldId = f.field.id;
    const projectReach = f.projectReach;
    if (coverage.load.state === 'ok') {
      if (schemesUnread) return schemesUnreadReachLabel(projectReach);
      const tm = teamManaged[fieldId];
      if (model === 'fieldConfigurations' && tm !== undefined) return companyManagedReachLabel(tm, projectReach);
      // a global context is known to reach every company-managed project even when another context was not read
      if (model !== 'fieldSchemes' && projectReach >= 0 && tm === undefined && !contextsReadIn(contextsMeta, fieldId)) return REACH_NOT_KNOWN;
      if (model === 'fieldSchemes') {
        const open = unplaced[fieldId];
        const split = outsideReach[fieldId];
        // both: Jira lists the field outside field schemes in more projects than the crawl named (it names 5 per field)
        if (open !== undefined && split !== undefined) return unplacedOutsideReachLabel(projectReach, split);
        if (open !== undefined) return unplacedReachLabel(open);
        if (split !== undefined) return outsideReachLabel(projectReach, split);
      }
      return reachLabel(projectReach, model, model === 'fieldSchemes' ? noReachOf(f) : undefined);
    }
    return coverage.load.state === 'error' ? reachCountLabel(projectReach) : '…';
  };
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<FieldSort>('dependents');
  const now = useMemo(() => new Date(), []);

  const rows = useMemo(() => (list.load.value ? sortFields(filterFields(list.load.value.fields, query), sort) : []), [list.load.value, query, sort]);

  return (
    <div>
      <h1 className="page-title">Custom fields</h1>
      <p className="page-lede">
        Every custom field in the snapshot with what depends on it. Open a field to see what a change would break.
        {list.load.value ? <> Snapshot as of {formatDateTime(list.load.value.asOf)}.</> : null}
        {model === 'fieldSchemes' ? <> On this site field schemes, not contexts, decide where a field is available: Reach counts the projects whose field scheme holds it; a cell says when Jira also lists the field in a project outside that project’s field scheme, or when where it is available is not known.</> : null}
      </p>

      <div className="toolbar">
        <label className="field-label">
          <span className="sr-only">Search fields</span>
          <input className="input input--search" type="search" placeholder="Search by name, id or type" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <label className="field-label">
          <span className="sr-only">Sort by</span>
          <select className="select" value={sort} onChange={(e) => setSort(e.target.value as FieldSort)}>
            <option value="dependents">Most dependents first</option>
            <option value="name">Name A to Z</option>
            <option value="lastUsed">Least recently used first</option>
          </select>
        </label>
        <span className="toolbar__spacer" />
        {list.load.value ? (
          <span className="muted small">
            {rows.length === list.load.value.fields.length ? plural(rows.length, 'field') : `${rows.length} of ${plural(list.load.value.fields.length, 'field')}`}
          </span>
        ) : null}
      </div>

      {list.load.state === 'loading' && !list.load.value ? <Loading what="fields" /> : null}
      {list.load.state === 'error' && list.load.error.code === 'NO_SNAPSHOT' ? (
        <Empty>No snapshot yet. Start a crawl on the Overview page; the fields appear here when it completes.</Empty>
      ) : null}
      {list.load.state === 'error' && list.load.error.code !== 'NO_SNAPSHOT' ? <ErrorNotice error={list.load.error} title="Could not list the fields" onRetry={list.reload} /> : null}

      {list.load.value && list.load.value.fields.length === 0 ? <Empty>The snapshot holds no custom fields. Either the site has none or the fields stage did not complete; see Not covered on the Overview.</Empty> : null}
      {list.load.value && list.load.value.fields.length > 0 && rows.length === 0 ? <Empty>No field matches “{query}”.</Empty> : null}

      {rows.length > 0 ? (
        <div className="table-wrap">
          <table className="table table--fields">
            <colgroup>
              <col className="col-field" />
              <col className="col-type" />
              <col className="col-used" />
              <col className="col-reach" />
              <col className="col-n" />
              <col className="col-what" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">Field</th>
                <th scope="col">Type</th>
                <th scope="col">Last used</th>
                <th scope="col">Reach</th>
                <th scope="col" className="num">Count</th>
                <th scope="col">What depends on it</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.field.id} className="clickable" onClick={() => onOpenField(r.field.id, r.field.name)}>
                  <td className="cell-field">
                    <button type="button" className="row-link" onClick={(e) => { e.stopPropagation(); onOpenField(r.field.id, r.field.name); }}>
                      {r.field.name}
                    </button>
                    <div className="muted small mono">
                      {r.field.id}
                      {r.field.isLocked ? ' · locked' : ''}
                    </div>
                  </td>
                  <td>{fieldTypeLabel(r.field)}</td>
                  <td>{lastUsedLabel(r.field, now)}</td>
                  <td>{reachText(r)}</td>
                  <td className={`num${r.dependents === 0 ? ' num--zero' : ''}`}>
                    <b>{r.dependents}</b>
                  </td>
                  <td className={r.dependents === 0 ? 'muted' : ''}>{countsSummary(r.counts, coverage.load.state === 'ok' ? model : null)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
