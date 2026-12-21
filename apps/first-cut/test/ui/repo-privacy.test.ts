// Round 7.3 (check: "repo files that will go public hold the site admin's Atlassian
// account id"): scripts/out/automation-rule.json (authorAccountId, actor.actor) and scripts/out/demo-ledger.json
// (roles.ITS.accountId) held the dev site admin's real account id. scripts/out is not git-ignored, and the tests read
// these files (the seeded automation export, the ledger's siteBaseUrl), so they stay in the repo, redacted to
// "<account id>". The repo is published, next to the app's claim that it stores no personal data.
//
// The real id is never written here: the test knows only its SHA-256, and fails on any file of the app (outside
// node_modules and build output) holding an Atlassian account id of the same shape with that hash.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const APP = fileURLToPath(new URL('../../', import.meta.url));
const OUT = join(APP, 'scripts', 'out');
/** SHA-256 of the dev site admin's account id (the account that seeded the demo site). */
const REAL_ID_SHA256 = '4dfe5a82a7272c56b93a4f6032f0921fa26f7220a410e6c176ef1312f2fa9d69';
/** An Atlassian account id of the current shape: a 6-digit prefix, a colon, a UUID. */
const ACCOUNT_ID = /\b\d{6}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g;
const SKIP_DIRS = new Set(['node_modules', 'build', 'dist', '.forge', '.git']);
const TEXT = /\.(ts|tsx|mts|cts|js|mjs|cjs|json|md|yml|yaml|txt|css|html)$/i;

function textFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) {
      if (!SKIP_DIRS.has(name)) textFiles(p, out);
    } else if (TEXT.test(name)) out.push(p);
  }
  return out;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** Every string value under a key that names an account (accountId, authorAccountId, ownerAccountId, actor), with its path. */
function accountValues(v: unknown, path: string, out: { path: string; value: string }[]): void {
  if (Array.isArray(v)) v.forEach((x, i) => accountValues(x, `${path}[${i}]`, out));
  else if (v !== null && typeof v === 'object') {
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (typeof x === 'string' && /^(accountId|authorAccountId|ownerAccountId|actor|emailAddress|displayName)$/.test(k)) out.push({ path: `${path}.${k}`, value: x });
      else accountValues(x, `${path}.${k}`, out);
    }
  }
}

describe('no real account id in the repo files that go public', () => {
  it('r7.3 no file of the app holds the seeding admin\'s account id (by its SHA-256)', () => {
    const hits: string[] = [];
    for (const f of textFiles(APP)) {
      const text = readFileSync(f, 'utf8');
      for (const m of text.matchAll(ACCOUNT_ID)) if (sha256(m[0]) === REAL_ID_SHA256) hits.push(relative(APP, f));
    }
    expect([...new Set(hits)]).toEqual([]);
  });

  it('r7.3 scripts/out (generated, not git-ignored) holds no account id at all, and its account fields are redacted', () => {
    const files = textFiles(OUT);
    expect(files.map((f) => relative(OUT, f).replace(/\\/g, '/'))).toEqual(expect.arrayContaining(['automation-rule.json', 'demo-ledger.json']));
    const shaped: string[] = [];
    const named: { file: string; path: string; value: string }[] = [];
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      if (text.match(ACCOUNT_ID)) shaped.push(relative(OUT, f));
      if (!f.toLowerCase().endsWith('.json')) continue;
      const found: { path: string; value: string }[] = [];
      accountValues(JSON.parse(text), '$', found);
      for (const x of found) if (x.value !== '<account id>') named.push({ file: relative(OUT, f), ...x });
    }
    expect(shaped).toEqual([]);
    expect(named).toEqual([]);
  });

  it('r7.3 the redacted files still read as before: the automation export keeps its rule, the ledger its site URL and ITS role', () => {
    const rule = (JSON.parse(readFileSync(join(OUT, 'automation-rule.json'), 'utf8')) as { rule: Record<string, unknown> }).rule;
    expect(rule['name']).toBe('Escalate S1 incidents');
    expect(rule['authorAccountId']).toBe('<account id>');
    expect(rule['actor']).toEqual({ type: 'ACCOUNT_ID', actor: '<account id>' });
    const ledger = JSON.parse(readFileSync(join(OUT, 'demo-ledger.json'), 'utf8')) as { siteBaseUrl: string; roles: Record<string, { roleId: string; roleName: string; accountId: string }> };
    expect(ledger.siteBaseUrl).toMatch(/^https:\/\//);
    expect(ledger.roles['ITS']).toEqual({ roleId: '10005', roleName: 'Service Desk Team', accountId: '<account id>' });
  });
});
