import { useCallback, useEffect, useRef, useState } from 'react';
import type { ScopeSummary } from '../../src/shared/types.js';

export const AUTO_PUBLISH_DELAY_MS = 5000;

export interface ScopeRef {
  project: string;
  scope_key: string;
}

const keyOf = (s: ScopeSummary) => `${s.project}\0${s.scope_key}\0${s.staged_count}`;
const toRef = ({ project, scope_key }: ScopeRef): ScopeRef => ({ project, scope_key });
const sameRefs = (a: ScopeRef[], b: ScopeRef[]) =>
  a.length === b.length && a.every((r, i) => r.project === b[i].project && r.scope_key === b[i].scope_key);

/** Scopes whose cards are all decided (nothing pending or deferred) and that still have unsent decisions. */
export function scopesReadyToPublish(scopes: ScopeSummary[]): ScopeSummary[] {
  return scopes.filter((s) => s.staged_count > 0 && s.pending_count === 0 && s.deferred_count === 0);
}

/**
 * Publishes a scope by itself once its last card is decided, after a short delay that can be cancelled.
 * `publish` receives the scopes that were ready when the delay started and returns the ones it actually sent;
 * a scope that could not be sent is not retried until its decisions change.
 */
export function useAutoPublish(opts: {
  enabled: boolean;
  scopes: ScopeSummary[];
  publish: (scopes: ScopeRef[]) => Promise<ScopeRef[]>;
  delayMs?: number;
}): { pending: ScopeRef[]; cancel: () => ScopeRef[] } {
  const { enabled, scopes, publish, delayMs = AUTO_PUBLISH_DELAY_MS } = opts;
  const [pending, setPendingState] = useState<ScopeRef[]>([]);
  // Only re-render when the list really changes; callers pass a fresh scopes array on every render.
  const setPending = (next: ScopeRef[]) => setPendingState((prev) => (sameRefs(prev, next) ? prev : next));
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = useRef<ScopeSummary[]>([]);
  const skipRef = useRef(new Set<string>());
  const publishRef = useRef(publish);
  publishRef.current = publish;

  const clearTimer = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
  };

  useEffect(() => {
    const readyNow = enabled ? scopesReadyToPublish(scopes) : [];
    // Forget a skipped scope once it is no longer ready in the same state (e.g. an undone card came back).
    const readyKeys = new Set(readyNow.map(keyOf));
    for (const k of skipRef.current) if (!readyKeys.has(k)) skipRef.current.delete(k);
    const ready = readyNow.filter((s) => !skipRef.current.has(keyOf(s)));
    pendingRef.current = ready;
    if (ready.length === 0) {
      clearTimer();
      setPending([]);
      return;
    }
    setPending(ready.map(toRef));
    if (timerRef.current) return;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      const target = pendingRef.current;
      setPending([]);
      void publishRef
        .current(target.map(toRef))
        .catch(() => [] as ScopeRef[])
        .then((sent) => {
          for (const s of target) {
            if (!sent.some((r) => r.project === s.project && r.scope_key === s.scope_key)) {
              skipRef.current.add(keyOf(s));
            }
          }
        });
    }, delayMs);
  }, [enabled, scopes, delayMs]);

  useEffect(() => clearTimer, []);

  const cancel = useCallback(() => {
    clearTimer();
    const cancelled = pendingRef.current;
    for (const s of cancelled) skipRef.current.add(keyOf(s));
    pendingRef.current = [];
    setPending([]);
    return cancelled.map(toRef);
  }, []);

  return { pending, cancel };
}
