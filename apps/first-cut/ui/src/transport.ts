// How the page reaches the resolver. In Jira it is @forge/bridge (invoke, view.theme.enable, router.open); with
// `?fixture=1` it is the in-memory fixture (transport-fixture.ts), so the page runs and can be screenshotted outside
// Forge. @forge/bridge is loaded with a dynamic import: its modules call the bridge at evaluation time and throw outside
// a Forge iframe, so the fixture path must never evaluate them.
import type { Answer, AnswerErrorBody, AnswerOf, MethodName, PayloadOf } from '../../src/api';

export interface Transport {
  kind: 'forge' | 'fixture';
  /** called once before the first render: enables the host theme in Forge */
  start(): Promise<void>;
  invoke<M extends MethodName>(method: M, payload: PayloadOf<M>): Promise<Answer<AnswerOf<M>>>;
  /** opens an absolute URL in a new tab (router.open in Forge, window.open in the fixture) */
  open(url: string): Promise<void>;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Accepts only the Answer shape; anything else (a host error object, undefined) is a BAD_ANSWER. */
export function asAnswer<T>(raw: unknown): Answer<T> {
  if (isRecord(raw) && 'body' in raw && isRecord(raw['body']) && 'ok' in raw['body']) raw = raw['body'];
  if (isRecord(raw) && raw['ok'] === true && 'value' in raw) return { ok: true, value: raw['value'] as T };
  if (isRecord(raw) && raw['ok'] === false && isRecord(raw['error'])) {
    const e = raw['error'];
    const error: AnswerErrorBody = { code: typeof e['code'] === 'string' ? e['code'] : 'UNKNOWN', message: typeof e['message'] === 'string' ? e['message'] : 'The resolver answered an error without a message.' };
    // the time Jira named for a long wait (the page waits for it instead of reading again at once); kept only when it is a time
    if (typeof e['retryAt'] === 'string' && !Number.isNaN(Date.parse(e['retryAt']))) error.retryAt = e['retryAt'];
    return { ok: false, error };
  }
  return { ok: false, error: { code: 'BAD_ANSWER', message: 'The resolver answered something the page did not expect.' } };
}

type Bridge = typeof import('@forge/bridge');
let bridgePromise: Promise<Bridge> | null = null;
const bridge = (): Promise<Bridge> => (bridgePromise ??= import('@forge/bridge'));

export function createForgeTransport(): Transport {
  return {
    kind: 'forge',
    async start() {
      try {
        await (await bridge()).view.theme.enable();
      } catch {
        // the host may not support theming; the page falls back to the tokens' light values
      }
    },
    async invoke(method, payload) {
      try {
        const b = await bridge();
        const raw: unknown = await b.invoke(method, payload as Record<string, unknown>);
        return asAnswer(raw);
      } catch (err) {
        const message = err instanceof Error ? err.message.split('\n')[0]?.trim() || 'The call to the app failed.' : 'The call to the app failed.';
        return { ok: false, error: { code: 'TRANSPORT', message } };
      }
    },
    async open(url) {
      const b = await bridge();
      await b.router.open(url);
    },
  };
}

export function wantsFixture(search: string): boolean {
  return /(?:^|[?&])fixture=1(?:&|$)/.test(search);
}
