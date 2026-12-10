// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';
import type { ScopeSummary } from '../../src/shared/types.js';
import { scopesReadyToPublish, useAutoPublish, type ScopeRef } from '../../web/src/useAutoPublish.js';

const scope = (over: Partial<ScopeSummary>): ScopeSummary => ({
  project: 'demo',
  scope_key: 'pr:1',
  meta: {},
  pending_count: 0,
  deferred_count: 0,
  staged_count: 0,
  approved_count: 0,
  rejected_count: 0,
  recent_conclusions: [],
  ...over,
});

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('auto publish', () => {
  it('treats a scope as ready only when nothing is pending or deferred and something is staged', () => {
    expect(scopesReadyToPublish([
      scope({ scope_key: 'a', staged_count: 2 }),
      scope({ scope_key: 'b', staged_count: 1, pending_count: 1 }),
      scope({ scope_key: 'c', staged_count: 1, deferred_count: 1 }),
      scope({ scope_key: 'd' }),
    ]).map((s) => s.scope_key)).toEqual(['a']);
  });

  it('publishes the finished scope after the delay', async () => {
    const publish = vi.fn(async (s: ScopeRef[]) => s);
    const { result, rerender } = renderHook((p: { scopes: ScopeSummary[] }) =>
      useAutoPublish({ enabled: true, scopes: p.scopes, publish, delayMs: 1000 }), {
      initialProps: { scopes: [scope({ staged_count: 1, pending_count: 1 })] },
    });
    expect(result.current.pending).toEqual([]);
    rerender({ scopes: [scope({ staged_count: 2 })] });
    expect(result.current.pending).toEqual([{ project: 'demo', scope_key: 'pr:1' }]);
    await act(async () => { vi.advanceTimersByTime(999); });
    expect(publish).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(publish).toHaveBeenCalledWith([{ project: 'demo', scope_key: 'pr:1' }]);
    expect(result.current.pending).toEqual([]);
  });

  it('does nothing when disabled', async () => {
    const publish = vi.fn(async (s: ScopeRef[]) => s);
    const { result } = renderHook(() =>
      useAutoPublish({ enabled: false, scopes: [scope({ staged_count: 1 })], publish, delayMs: 10 }));
    await act(async () => { vi.advanceTimersByTime(100); });
    expect(publish).not.toHaveBeenCalled();
    expect(result.current.pending).toEqual([]);
  });

  it('cancel stops the publish and does not restart it until the decisions change', async () => {
    const publish = vi.fn(async (s: ScopeRef[]) => s);
    const ready = [scope({ staged_count: 2 })];
    const { result, rerender } = renderHook((p: { scopes: ScopeSummary[] }) =>
      useAutoPublish({ enabled: true, scopes: p.scopes, publish, delayMs: 1000 }), { initialProps: { scopes: ready } });
    let cancelled: ScopeRef[] = [];
    act(() => { cancelled = result.current.cancel(); });
    expect(cancelled).toEqual([{ project: 'demo', scope_key: 'pr:1' }]);
    rerender({ scopes: [scope({ staged_count: 2 })] });
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(publish).not.toHaveBeenCalled();
    // the undone card comes back and is decided again
    rerender({ scopes: [scope({ staged_count: 1, pending_count: 1 })] });
    rerender({ scopes: [scope({ staged_count: 2 })] });
    expect(result.current.pending).toHaveLength(1);
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('stops waiting when a new card arrives before the delay ends', async () => {
    const publish = vi.fn(async (s: ScopeRef[]) => s);
    const { result, rerender } = renderHook((p: { scopes: ScopeSummary[] }) =>
      useAutoPublish({ enabled: true, scopes: p.scopes, publish, delayMs: 1000 }), {
      initialProps: { scopes: [scope({ staged_count: 1 })] },
    });
    rerender({ scopes: [scope({ staged_count: 1, pending_count: 1 })] });
    expect(result.current.pending).toEqual([]);
    await act(async () => { vi.advanceTimersByTime(2000); });
    expect(publish).not.toHaveBeenCalled();
  });

  it('does not retry a scope that could not be sent until its decisions change', async () => {
    const publish = vi.fn(async () => [] as ScopeRef[]);
    const { rerender } = renderHook((p: { scopes: ScopeSummary[] }) =>
      useAutoPublish({ enabled: true, scopes: p.scopes, publish, delayMs: 1000 }), {
      initialProps: { scopes: [scope({ staged_count: 1 })] },
    });
    await act(async () => { vi.advanceTimersByTime(1000); });
    rerender({ scopes: [scope({ staged_count: 1 })] });
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(publish).toHaveBeenCalledTimes(1);
  });
});
