import type {
  BatchExportPayload,
  BatchRecord,
  CardDetail,
  ReasonCodeDef,
  ReviewInput,
  ReviewRecord,
  ScopeSummary,
} from '../../src/shared/types.js';

const TOKEN_STORAGE_KEY = 'reviewdeck_token';

export function getSavedToken(): string {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

export function setSavedToken(token: string): void {
  try {
    if (token.trim()) localStorage.setItem(TOKEN_STORAGE_KEY, token.trim());
    else localStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // ignore storage errors in restricted contexts
  }
}

async function apiFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
  const token = getSavedToken();
  const headers = new Headers(init.headers);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(url, { ...init, headers });
  if (res.status === 401) {
    throw new Error('UNAUTHORIZED');
  }
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

export const api = {
  health: () =>
    apiFetch<{
      ok: boolean;
      auth_required: boolean;
      auto_publish?: boolean;
      reason_codes: ReasonCodeDef[];
    }>('/api/v1/health'),

  listCards: (filter: { project?: string; scope_key?: string }, status: 'active' | 'undoable') => {
    const qs = new URLSearchParams({ status });
    if (filter?.project) qs.set('project', filter.project);
    if (filter?.scope_key) qs.set('scope_key', filter.scope_key);
    return apiFetch<{ cards: CardDetail[] }>(`/api/v1/cards?${qs.toString()}`);
  },

  listScopes: () => apiFetch<{ scopes: ScopeSummary[] }>('/api/v1/scopes'),

  stageReview: (cardId: string, body: ReviewInput) =>
    apiFetch<{ review: ReviewRecord }>(`/api/v1/cards/${cardId}/review`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  deferCard: (cardId: string) =>
    apiFetch<{ id: string; status: 'deferred' }>(`/api/v1/cards/${cardId}/defer`, {
      method: 'POST',
    }),

  undoReview: (cardId: string) =>
    apiFetch<{ id: string; status: 'pending' }>(`/api/v1/cards/${cardId}/review`, {
      method: 'DELETE',
    }),

  publishScope: (filter: { project?: string; scope_key?: string }) =>
    apiFetch<{ batches: BatchRecord[]; purged_media_count: number }>('/api/v1/batches/publish', {
      method: 'POST',
      body: JSON.stringify(filter),
    }),

  exportJson: (filter: { project?: string; scope_key?: string; include_staged?: boolean }) => {
    const qs = new URLSearchParams();
    if (filter.project) qs.set('project', filter.project);
    if (filter.scope_key) qs.set('scope_key', filter.scope_key);
    if (filter.include_staged) qs.set('include_staged', 'true');
    return apiFetch<{ batches: BatchExportPayload[] }>(`/api/v1/batches?${qs.toString()}`);
  },
};

export async function copyTextWithFallback(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
