import type { ScopeSummary } from '../../../src/shared/types.js';

interface ScopesViewProps {
  scopes: ScopeSummary[];
  onSelectScope: (project: string, scopeKey: string) => void;
  onPublishScope: (project: string, scopeKey: string) => void;
  onCopyScopeJson: (project: string, scopeKey: string) => void;
}

export function ScopesView({
  scopes,
  onSelectScope,
  onPublishScope,
  onCopyScopeJson,
}: ScopesViewProps) {
  if (scopes.length === 0) {
    return (
      <div className="flex h-full items-center justify-center text-center text-sm text-zinc-400">
        登録されている案件はありません
      </div>
    );
  }

  return (
    <div className="h-full space-y-3 overflow-y-auto pb-6">
      {scopes.map((s) => {
        const remaining = s.pending_count + s.deferred_count;
        return (
          <div
            key={`${s.project}::${s.scope_key}`}
            className="rounded-3xl border border-white/10 bg-zinc-900/90 p-4 space-y-3"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <span className="rounded-md bg-white/10 px-2 py-0.5 text-xs font-bold text-white">
                    {s.project}
                  </span>
                  <span className="text-sm font-semibold text-zinc-200">{s.scope_key}</span>
                </div>
                <div className="mt-1 flex flex-wrap gap-2 text-xs text-zinc-400">
                  <span>未確認 {s.pending_count}</span>
                  {s.deferred_count > 0 && <span className="text-sky-300">保留 {s.deferred_count}</span>}
                  <span className="text-emerald-400">LIKE {s.approved_count}</span>
                  <span className="text-rose-400">BAD {s.rejected_count}</span>
                  {s.latest_revision && <span className="font-mono">{s.latest_revision.slice(0, 7)}</span>}
                </div>
              </div>
              {remaining > 0 && (
                <button
                  type="button"
                  onClick={() => onSelectScope(s.project, s.scope_key)}
                  className="shrink-0 rounded-full bg-white px-3.5 py-1.5 text-xs font-bold text-zinc-950 active:scale-95"
                >
                  見る ({remaining})
                </button>
              )}
            </div>

            {s.staged_count > 0 ? (
              <div className="flex items-center justify-between rounded-2xl bg-emerald-950/45 px-3 py-2 text-xs">
                <span className="text-emerald-200">未送信の判断 {s.staged_count}件</span>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => onCopyScopeJson(s.project, s.scope_key)}
                    className="rounded-full bg-white/10 px-2.5 py-1 font-semibold text-white"
                  >
                    JSONコピー
                  </button>
                  <button
                    type="button"
                    onClick={() => onPublishScope(s.project, s.scope_key)}
                    className="rounded-full bg-emerald-500 px-3 py-1 font-bold text-zinc-950"
                  >
                    確定して返す
                  </button>
                </div>
              </div>
            ) : (
              s.approved_count + s.rejected_count > 0 && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => onCopyScopeJson(s.project, s.scope_key)}
                    className="rounded-full bg-white/10 px-3 py-1 text-xs font-semibold text-zinc-200 active:scale-95"
                  >
                    JSONコピー
                  </button>
                </div>
              )
            )}

            {/* Lightweight text-only conclusions (no media retained) */}
            {s.recent_conclusions.length > 0 && (
              <div className="space-y-1 border-t border-white/5 pt-2">
                {s.recent_conclusions.slice(0, 5).map((c, idx) => (
                  <div
                    key={`${c.item_key}-${idx}`}
                    className="flex items-center gap-2 text-xs text-zinc-300"
                  >
                    <span
                      className={
                        c.decision === 'approved' ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'
                      }
                    >
                      {c.decision === 'approved' ? '♥' : '✕'}
                    </span>
                    <span className="truncate flex-1">{c.conclusion}</span>
                    <span className="shrink-0 font-mono text-[10px] text-zinc-500">
                      v{c.version_num}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
