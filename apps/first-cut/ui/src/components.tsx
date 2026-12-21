// Small presentational pieces shared by the pages. No inline styles; every class is in styles.css.
import type { ReactNode } from 'react';
import type { Effect } from '../../src/impact/types';
import type { StageMeta } from '../../src/model/types';
import { EFFECT_CLASS, EFFECT_LABEL, inlineCodeParts } from './format';

/** A report sentence as text, with any backticked run (`is EMPTY`) shown as inline code instead of literal backticks. */
export function Prose({ text }: { text: string }) {
  return (
    <>
      {inlineCodeParts(text).map((p, i) => (p.code ? <code key={i} className="inline-code">{p.text}</code> : p.text))}
    </>
  );
}

export function EffectBadge({ effect }: { effect: Effect }) {
  return <span className={`badge badge--${EFFECT_CLASS[effect]}`}>{EFFECT_LABEL[effect]}</span>;
}

const STATUS_WORD: Record<StageMeta['status'], string> = { pending: 'Pending', running: 'Running', done: 'Done', failed: 'Failed', skipped: 'Skipped' };

export function StatusBadge({ status }: { status: StageMeta['status'] }) {
  return <span className={`badge badge--${status}`}>{STATUS_WORD[status]}</span>;
}

export function RuleTag({ rule }: { rule: string }) {
  return (
    <span className="rule-tag" title={`Rule ${rule} of the verdict table: the same input always gives this verdict`}>
      {rule}
    </span>
  );
}

/** An error answer. With `onRetry`, a Try again button asks for the same answer once more. */
export function ErrorNotice({ error, title, onRetry }: { error: { code: string; message: string }; title?: string; onRetry?: () => void }) {
  return (
    <div className="notice notice--error" role="alert">
      <span className="notice__code">{error.code}</span>
      <div className="notice__body">
        {title ? <p><b>{title}</b></p> : null}
        <p>{error.message}</p>
        {onRetry ? (
          <p>
            <button type="button" className="btn btn--small" onClick={onRetry}>
              Try again
            </button>
          </p>
        ) : null}
      </div>
    </div>
  );
}

export function Notice({ kind, children }: { kind: 'info' | 'warning' | 'success' | 'neutral'; children: ReactNode }) {
  return (
    <div className={`notice${kind === 'neutral' ? '' : ` notice--${kind}`}`} role={kind === 'warning' ? 'alert' : 'status'}>
      <div className="notice__body">{children}</div>
    </div>
  );
}

export function Loading({ what }: { what: string }) {
  return (
    <p className="loading" role="status">
      Loading {what}…
    </p>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

/** `noLink` is why there is no url (format.ts noLinkReason); it is the disabled button's tooltip. */
export function LinkButton({ url, label = 'Open in Jira', noLink, onOpen }: { url: string | null; label?: string; noLink: string; onOpen: (url: string) => void }) {
  if (!url) {
    return (
      <button type="button" className="btn btn--small btn--subtle" disabled title={noLink}>
        {label}
      </button>
    );
  }
  return (
    <button type="button" className="btn btn--small" onClick={() => onOpen(url)} title={url}>
      {label} ↗
    </button>
  );
}

export function NotCoveredList({ lines }: { lines: readonly string[] }) {
  if (lines.length === 0) return <p className="muted">Everything this app reads was read.</p>;
  return (
    <ul className="not-covered">
      {lines.map((l, i) => (
        <li key={i}>{l}</li>
      ))}
    </ul>
  );
}

export function Footer() {
  return (
    <footer className="footer">
      <span>Config Truth · built by Shaugato Paroi, Melbourne · reads your site, guesses nothing</span>
      <span>The engine is deterministic; a human decides.</span>
    </footer>
  );
}
