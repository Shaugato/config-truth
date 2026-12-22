// Loading state for one resolver call. `useAnswer` re-runs when the key changes and ignores answers to a superseded
// call; `reload` runs it again (used after Start crawl, after an import, by the Overview's crawl.status poll, and by Try again).
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Answer, AnswerErrorBody, AnswerOf, MethodName, PayloadOf } from '../../src/api';
import type { Transport } from './transport';
import { toAnswerError, unpackImpactReport } from '../../src/resolver-deps';
import type { ImpactAnswer } from '../../src/resolver-deps';

/**
 * An answer as the page uses it: field.impact's answer unpacked (a report too large for one Forge answer shares its
 * project key lists, src/resolver-deps.ts packImpactReport); every other answer as it came.
 */
export function pageValue<M extends MethodName>(method: M, value: AnswerOf<M>): AnswerOf<M> {
  return method === 'field.impact' ? (unpackImpactReport(value as ImpactAnswer) as AnswerOf<M>) : value;
}

/** How many times the joined field list starts again when a crawl replaced the snapshot between its pages. */
const FIELDS_LIST_RESTARTS = 2;

/** A cap on the pages of one field list, so an answer that never ends the list cannot keep the page asking. */
const FIELDS_LIST_MAX_PAGES = 1000;

/**
 * The whole field list: fields.list answers one page at a time (Forge refuses an invoke answer over 5 MB, so a site with
 * thousands of custom fields needs several), and this asks for every page and joins them into one answer. Every page
 * must come from the same snapshot (the same asOf): when a crawl replaced it between pages the list starts again, and
 * after FIELDS_LIST_RESTARTS more tries the answer is SNAPSHOT_CHANGED, as when the snapshot changes during one read. A
 * failed page fails the list. An answer whose next offset does not move forward is BAD_ANSWER.
 */
export async function wholeFieldsList(transport: Pick<Transport, 'invoke'>): Promise<Answer<AnswerOf<'fields.list'>>> {
  for (let attempt = 0; attempt <= FIELDS_LIST_RESTARTS; attempt++) {
    const first = await transport.invoke('fields.list', {});
    if (!first.ok) return first;
    const { asOf } = first.value;
    const fields = [...first.value.fields];
    const idleSchemeUse = { ...(first.value.idleSchemeUse ?? {}) };
    const usedToo = { ...(first.value.unseenSchemeUseOfUsedFields ?? {}) };
    const unplaced = { ...(first.value.unplacedAvailability ?? {}) };
    const outsideReach = { ...(first.value.outsideSchemeReach ?? {}) };
    const teamManaged = { ...(first.value.globalContextTeamManaged ?? {}) };
    let offset = 0;
    let next = first.value.nextOffset;
    let changed = false;
    for (let pages = 1; next !== undefined; pages++) {
      if (!Number.isSafeInteger(next) || next <= offset || pages >= FIELDS_LIST_MAX_PAGES) {
        return { ok: false, error: { code: 'BAD_ANSWER', message: 'The resolver answered something the page did not expect.' } };
      }
      offset = next;
      const page = await transport.invoke('fields.list', { offset });
      if (!page.ok) return page;
      if (page.value.asOf !== asOf) {
        changed = true;
        break;
      }
      fields.push(...page.value.fields);
      Object.assign(idleSchemeUse, page.value.idleSchemeUse ?? {});
      Object.assign(usedToo, page.value.unseenSchemeUseOfUsedFields ?? {});
      Object.assign(unplaced, page.value.unplacedAvailability ?? {});
      Object.assign(outsideReach, page.value.outsideSchemeReach ?? {});
      Object.assign(teamManaged, page.value.globalContextTeamManaged ?? {});
      next = page.value.nextOffset;
    }
    if (!changed) {
      return { ok: true, value: { asOf, fields, idleSchemeUse, unseenSchemeUseOfUsedFields: usedToo, unplacedAvailability: unplaced, outsideSchemeReach: outsideReach, globalContextTeamManaged: teamManaged, total: fields.length } };
    }
  }
  return { ok: false, error: toAnswerError(new Error('SNAPSHOT_CHANGED')) };
}

/** One call as the page makes it: the field list joined from all its pages, every other method one invoke. */
export function invokeWhole<M extends MethodName>(transport: Pick<Transport, 'invoke'>, method: M, payload: PayloadOf<M>): Promise<Answer<AnswerOf<M>>> {
  if (method === 'fields.list') return wholeFieldsList(transport) as Promise<Answer<AnswerOf<M>>>;
  return transport.invoke(method, payload);
}

export type Load<T> =
  | { state: 'loading'; value: T | null }
  | { state: 'error'; error: AnswerErrorBody; value: T | null }
  | { state: 'ok'; value: T };

export function useAnswer<M extends MethodName>(
  transport: Transport,
  method: M,
  payload: PayloadOf<M>,
  key: string = JSON.stringify(payload),
  enabled = true,
): { load: Load<AnswerOf<M>>; reload: () => number; valueKey: string | null; loadKey: string | null; valueTick: number } {
  // `valueKey` is the key of the call whose answer `load.value` is: after the key changes, `load.value` still holds the
  // previous key's answer until the new one arrives, and a caller that must not show it as the new key's answer checks this.
  // `loadKey` is the key of the call `load.state` is about: in the render right after the key changes (before the new
  // call starts) it is still the old key, so an error there is the old key's error, not the new one's
  // `valueTick` is the reload count (what `reload` returned) of the call whose answer `load.value` is, -1 before any
  // answer: a caller that must know an answer was read after some moment compares it with the reload it made then
  const [st, setSt] = useState<{ load: Load<AnswerOf<M>>; valueKey: string | null; loadKey: string | null; valueTick: number }>({ load: { state: 'loading', value: null }, valueKey: null, loadKey: null, valueTick: -1 });
  const [tick, setTick] = useState(0);
  const tickRef = useRef(0);
  const latest = useRef(0);
  const payloadRef = useRef(payload);
  payloadRef.current = payload;

  useEffect(() => {
    if (!enabled) return;
    const id = ++latest.current;
    const callTick = tick;
    setSt((prev) => ({ load: { state: 'loading', value: prev.load.value }, valueKey: prev.valueKey, loadKey: key, valueTick: prev.valueTick }));
    void invokeWhole(transport, method, payloadRef.current).then((a: Answer<AnswerOf<M>>) => {
      if (id !== latest.current) return;
      if (a.ok) setSt({ load: { state: 'ok', value: pageValue(method, a.value) }, valueKey: key, loadKey: key, valueTick: callTick });
      else setSt((prev) => ({ load: { state: 'error', error: a.error, value: prev.load.value }, valueKey: prev.valueKey, loadKey: key, valueTick: prev.valueTick }));
    });
  }, [transport, method, key, tick, enabled]);

  /** Reads again; answers the reload count of that read (valueTick once its answer is in). */
  const reload = useCallback(() => {
    tickRef.current += 1;
    setTick(tickRef.current);
    return tickRef.current;
  }, []);
  return { load: st.load, reload, valueKey: st.valueKey, loadKey: st.loadKey, valueTick: st.valueTick };
}

/**
 * `value` once it has stopped changing for `ms` (the rename box: one field.impact call per pause, not per keystroke).
 * `flush` makes the current value the debounced one at once (Enter in the box).
 */
export function useDebounced<T>(value: T, ms: number): [T, () => void] {
  const [settled, setSettled] = useState(value);
  const valueRef = useRef(value);
  valueRef.current = value;
  useEffect(() => {
    const h = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(h);
  }, [value, ms]);
  const flush = useCallback(() => setSettled(valueRef.current), []);
  return [settled, flush];
}

/**
 * A key that follows `key` once it has stopped changing for `ms`, so a burst of changes (arrow keys moving through a
 * select or a list, ticks in a row of checkboxes) sends one call, not one per step. A change to another `group` (a new
 * chip, or a value that is already debounced elsewhere, such as the rename box) is followed at once, in the same render.
 */
export function useSettledKey(key: string, group: string, ms: number): string {
  const [settled, setSettled] = useState({ key, group });
  const immediate = settled.key !== key && settled.group !== group;
  useEffect(() => {
    if (settled.key === key) return;
    if (settled.group !== group) {
      setSettled({ key, group });
      return;
    }
    const h = setTimeout(() => setSettled({ key, group }), ms);
    return () => clearTimeout(h);
  }, [key, group, ms, settled.key, settled.group]);
  return immediate ? key : settled.key;
}

/**
 * False while the page's tab is hidden (document.visibilityState), so a poll can stop while nobody sees it. In Forge the
 * page is an iframe, and an iframe's document follows the visibility of the tab it is in.
 */
export function usePageVisible(): boolean {
  const read = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';
  const [visible, setVisible] = useState(read);
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onChange = () => setVisible(read());
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  return visible;
}

/** A one-shot action (Start crawl, Import, Clear): pending flag, last error, last value. */
export function useAction<M extends MethodName>(transport: Transport, method: M) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<AnswerErrorBody | null>(null);
  const [value, setValue] = useState<AnswerOf<M> | null>(null);
  const run = useCallback(
    async (payload: PayloadOf<M>): Promise<Answer<AnswerOf<M>>> => {
      setPending(true);
      setError(null);
      const a = await transport.invoke(method, payload);
      setPending(false);
      if (a.ok) setValue(a.value);
      else setError(a.error);
      return a;
    },
    [transport, method],
  );
  const reset = useCallback(() => {
    setError(null);
    setValue(null);
  }, []);
  return { run, pending, error, value, reset };
}
