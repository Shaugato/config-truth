// The hand-written manifest passes @forge/manifest's full local validation (schema, modules, handlers, resources).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validate } from '@forge/manifest';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';

const APP_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
type Obj = Record<string, unknown>;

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

  // Jira Software has no classic scopes, and each agile endpoint's OpenAPI security names one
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

  it("passes @forge/manifest's full local validation", async () => {
    const res = await validate(false, join(APP_DIR, 'manifest.yml'));
    const errors = (res.errors ?? []).filter((e) => e.level === 'error').map((e) => e.message);
    expect(errors).toEqual([]);
    expect(res.success).toBe(true);
  });
});
