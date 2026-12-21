// Loading state for one resolver call. `useAnswer` re-runs when the key changes and ignores answers to a superseded
// call; `reload` runs it again (used after Start crawl, after an import, by the 3 s poll, and by Try again).
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Answer, AnswerOf, MethodName, PayloadOf } from '../../src/api';
import type { Transport } from './transport';
import { unpackImpactReport } from '../../src/resolver-deps';
import type { ImpactAnswer } from '../../src/resolver-deps';

/**
 * An answer as the page uses it: field.impact's answer unpacked (a report too large for one Forge answer shares its
 * project key lists, src/resolver-deps.ts packImpactReport); every other answer as it came.
 */
export function pageValue<M extends MethodName>(method: M, value: AnswerOf<M>): AnswerOf<M> {
  return method === 'field.impact' ? (unpackImpactReport(value as ImpactAnswer) as AnswerOf<M>) : value;
}

export type Load<T> =
  | { state: 'loading'; value: T | null }
  | { state: 'error'; error: { code: string; message: string }; value: T | null }
  | { state: 'ok'; value: T };

export function useAnswer<M extends MethodName>(
  transport: Transport,
  method: M,
  payload: PayloadOf<M>,
  key: string = JSON.stringify(payload),
  enabled = true,
): { load: Load<AnswerOf<M>>; reload: () => void; valueKey: string | null; loadKey: string | null } {
  // `valueKey` is the key of the call whose answer `load.value` is: after the key changes, `load.value` still holds the
  // previous key's answer until the new one arrives, and a caller that must not show it as the new key's answer checks this.
  // `loadKey` is the key of the call `load.state` is about: in the render right after the key changes (before the new
  // call starts) it is still the old key, so an error there is the old key's error, not the new one's
  const [st, setSt] = useState<{ load: Load<AnswerOf<M>>; valueKey: string | null; loadKey: string | null }>({ load: { state: 'loading', value: null }, valueKey: null, loadKey: null });
  const [tick, setTick] = useState(0);
  const latest = useRef(0);
  const payloadRef = useRef(payload);
  payloadRef.current = payload;

  useEffect(() => {
    if (!enabled) return;
    const id = ++latest.current;
    setSt((prev) => ({ load: { state: 'loading', value: prev.load.value }, valueKey: prev.valueKey, loadKey: key }));
    void transport.invoke(method, payloadRef.current).then((a: Answer<AnswerOf<M>>) => {
      if (id !== latest.current) return;
      if (a.ok) setSt({ load: { state: 'ok', value: pageValue(method, a.value) }, valueKey: key, loadKey: key });
      else setSt((prev) => ({ load: { state: 'error', error: a.error, value: prev.load.value }, valueKey: prev.valueKey, loadKey: key }));
    });
  }, [transport, method, key, tick, enabled]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { load: st.load, reload, valueKey: st.valueKey, loadKey: st.loadKey };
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

/** Runs `fn` every `ms` while `active`; the first run happens after `ms`, not at once. */
export function useInterval(fn: () => void, ms: number, active: boolean): void {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!active) return;
    const h = setInterval(() => ref.current(), ms);
    return () => clearInterval(h);
  }, [ms, active]);
}

/** A one-shot action (Start crawl, Import, Clear): pending flag, last error, last value. */
export function useAction<M extends MethodName>(transport: Transport, method: M) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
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
