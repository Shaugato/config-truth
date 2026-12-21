// The hand-written manifest passes @forge/manifest's full local validation (schema, modules, handlers, resources).
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validate } from '@forge/manifest';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';

const APP_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
type Obj = Record<string, unknown>;
// Jira's OpenAPI spec is a large downloaded file kept out of the published repository; the scope check below needs it
// and is skipped where it is not present.
const JIRA_OPENAPI = join(APP_DIR, '..', '..', 'tools', 'reach-check', 'openapi', 'jira-platform.json');

describe('manifest.yml', () => {
  const manifest = parseYaml(readFileSync(join(APP_DIR, 'manifest.yml'), 'utf8')) as Obj;
  const modules = manifest['modules'] as Record<string, Obj[]>;

  it('declares the admin page, the resolver, the 900 s consumer and the Custom UI resource', () => {
    expect(modules['jira:adminPage']?.[0]).toMatchObject({ key: 'ct-first-cut-admin', resource: 'admin-ui', resolver: { function: 'resolver' } });
    const fns = Object.fromEntries((modules['function'] ?? []).map((f) => [f['key'], f]));
    expect(fns['resolver']).toMatchObject({ handler: 'index.handler' });
    expect(fns['crawl-consumer']).toMatchObject({ handler: 'index.crawlConsumer', timeoutSeconds: 900 });
    expect(modules['consumer']?.[0]).toMatchObject({ queue: 'crawl-queue', function: 'crawl-consumer' });
    expect((manifest['resources'] as Obj[])[0]).toMatchObject({ key: 'admin-ui', path: 'static/admin' });
    expect((manifest['permissions'] as Obj)['scopes']).toEqual(expect.arrayContaining(['storage:app', 'manage:jira-configuration', 'read:jira-work']));
  });

  // round 3.2 (skeptic forge): Jira Software has no classic scopes, and each agile endpoint's OpenAPI security names one
  // OAuth2 requirement, so every scope in it must be granted; without them the asApp boards stage gets 401 and is skipped
  it('grants every OAuth2 scope the agile endpoints of the boards stage need (read:project:jira, read:jql:jira included)', () => {
    const spec = JSON.parse(readFileSync(join(APP_DIR, '..', '..', 'tools', 'reach-check', 'openapi', 'jira-software.json'), 'utf8')) as {
      paths: Record<string, { get?: { security?: Record<string, string[]>[] } }>;
    };
    const granted = new Set((manifest['permissions'] as Obj)['scopes'] as string[]);
    const paths = ['/rest/agile/1.0/board', '/rest/agile/1.0/board/{boardId}/configuration', '/rest/agile/1.0/board/{boardId}/project', '/rest/agile/1.0/board/{boardId}/quickfilter'];
    const missing: string[] = [];
    for (const p of paths) {
      const oauth = spec.paths[p]?.get?.security?.find((s) => s['OAuth2'] !== undefined)?.['OAuth2'];
      expect(oauth, p).toBeDefined();
      for (const scope of oauth ?? []) if (!granted.has(scope)) missing.push(`${p}: ${scope}`);
    }
    expect(missing).toEqual([]);
    expect([...granted]).toEqual(expect.arrayContaining(['read:project:jira', 'read:jql:jira']));
  });

  // A service desk's restricted request types and hidden form fields are shown only to a desk administrator, so the
  // requestTypes stage needs to know per desk whether the app holds Administer projects there. GET
  // /rest/api/3/mypermissions answers that, and its OpenAPI security asks only read:jira-work, which the app already
  // holds: no new scope (and no reinstall) is needed for that check.
  it.skipIf(!existsSync(JIRA_OPENAPI))('grants the scope GET /rest/api/3/mypermissions needs (the desk-administrator check), with no new scope', () => {
    const spec = JSON.parse(readFileSync(JIRA_OPENAPI, 'utf8')) as {
      paths: Record<string, { get?: { security?: Record<string, string[]>[]; 'x-experimental'?: boolean; 'x-forge-requires-app-user'?: boolean } }>;
    };
    const op = spec.paths['/rest/api/3/mypermissions']?.get;
    const oauth = op?.security?.find((s) => s['OAuth2'] !== undefined)?.['OAuth2'];
    expect(oauth).toEqual(['read:jira-work']);
    expect(op?.['x-experimental']).toBeUndefined();
    expect(op?.['x-forge-requires-app-user']).toBeUndefined();
    const granted = new Set((manifest['permissions'] as Obj)['scopes'] as string[]);
    for (const scope of oauth ?? []) expect(granted.has(scope), scope).toBe(true);
  });

  it("passes @forge/manifest's full local validation", async () => {
    const res = await validate(false, join(APP_DIR, 'manifest.yml'));
    const errors = (res.errors ?? []).filter((e) => e.level === 'error').map((e) => e.message);
    expect(errors).toEqual([]);
    expect(res.success).toBe(true);
  });
});
