// The admin page shell: header with the site, left nav, one of four pages, footer. A simple state router. Every nav
// click mounts its page afresh (a key bumped per click), so clicking the page already open reads it again: an error the
// page showed (a crawl replaced the snapshot while it was read) is asked again, not left on screen.
//
// Two things outlive a page's mount, so a nav click never loses them:
// - the site URL (site.info): asked when the app opens, and again on a nav click or Try again while it is not known
//   (the call failed, or answered with no URL), so the report rows' Open buttons are not off for the whole visit;
// - the Automation page's import session (the chosen file and an import running part by part): it lives here, so
//   clicking a nav item while an import runs neither drops its progress nor turns the file input back on, and the page
//   re-reads the stored import when the import ends, whichever mount of the page is on screen.
import { useState } from 'react';
import { Footer } from './components';
import { versionLabel } from './format';
import { useAnswer } from './hooks';
import { AutomationPage, useAutomationSession } from './pages/Automation';
import { FieldPage } from './pages/Field';
import { FieldsPage } from './pages/Fields';
import { OverviewPage } from './pages/Overview';
import type { Transport } from './transport';

export type Route = { page: 'overview' } | { page: 'fields' } | { page: 'field'; fieldId: string; fieldName?: string } | { page: 'automation' };

const NAV: { page: Route['page']; label: string }[] = [
  { page: 'overview', label: 'Overview' },
  { page: 'fields', label: 'Custom fields' },
  { page: 'automation', label: 'Automation rules' },
];

export function App({ transport }: { transport: Transport }) {
  const [route, setRoute] = useState<Route>({ page: 'overview' });
  /** bumped on every nav click: the page's key, so a click on the open page remounts it and its calls run again */
  const [visit, setVisit] = useState(0);
  const site = useAnswer(transport, 'site.info', {}, 'site');
  const automation = useAutomationSession();
  const baseUrl = site.load.value?.baseUrl ?? null;
  /** the site URL is not known and no request for it is under way: a nav click or Try again asks for it again */
  const siteUnknown = site.load.state === 'error' || (site.load.state === 'ok' && !site.load.value.baseUrl);
  const siteReading = site.load.state === 'loading';
  const go = (r: Route) => {
    setRoute(r);
    setVisit((v) => v + 1);
    if (siteUnknown) site.reload();
  };
  const activeNav = route.page === 'field' ? 'fields' : route.page;

  return (
    <div className="app">
      <header className="header">
        <div className="brand">
          <span className="brand__name">Config Truth</span>
          <span className="brand__tag">custom fields · what a change would break</span>
        </div>
        <div className="header__site">
          {site.load.state === 'ok' ? (
            <>
              <span>{baseUrl ? baseUrl.replace(/^https?:\/\//, '') : 'Site URL unknown: it could not be read from Jira.'}</span>
              {site.load.value.environment ? <span className="badge">{site.load.value.environment}</span> : null}
              {versionLabel(site.load.value.appVersion) ? <span className="mono">{versionLabel(site.load.value.appVersion)}</span> : null}
            </>
          ) : site.load.state === 'error' ? (
            <span title={site.load.error.code}>Site URL unknown: {site.load.error.message}</span>
          ) : (
            <span>…</span>
          )}
          {siteUnknown ? (
            <button type="button" className="btn btn--small" onClick={site.reload}>
              Try again
            </button>
          ) : null}
          {transport.kind === 'fixture' ? <span className="badge badge--may">Fixture data</span> : null}
        </div>
      </header>

      <nav className="nav" aria-label="Pages">
        <ul className="nav__list">
          {NAV.map((n) => (
            <li key={n.page}>
              <button type="button" className={`nav__item${activeNav === n.page ? ' nav__item--active' : ''}`} aria-current={activeNav === n.page ? 'page' : undefined} onClick={() => go({ page: n.page } as Route)}>
                {n.label}
              </button>
            </li>
          ))}
        </ul>
        <p className="nav__hint">Read-only. The app writes nothing to Jira; every verdict names the rule that judged it.</p>
      </nav>

      <main className="main">
        {route.page === 'overview' ? <OverviewPage key={visit} transport={transport} /> : null}
        {route.page === 'fields' ? <FieldsPage key={visit} transport={transport} onOpenField={(fieldId, fieldName) => go({ page: 'field', fieldId, ...(fieldName ? { fieldName } : {}) })} /> : null}
        {route.page === 'field' ? (
          <FieldPage
            key={`${visit}:${route.fieldId}`}
            transport={transport}
            fieldId={route.fieldId}
            {...(route.fieldName ? { fieldName: route.fieldName } : {})}
            baseUrl={baseUrl}
            siteReading={siteReading}
            onBack={() => go({ page: 'fields' })}
          />
        ) : null}
        {route.page === 'automation' ? <AutomationPage key={visit} transport={transport} session={automation} /> : null}
      </main>

      <Footer />
    </div>
  );
}
