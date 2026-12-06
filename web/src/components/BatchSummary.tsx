interface BatchSummaryProps {
  stagedCount: number;
  busy: boolean;
  onPublish: () => void;
  onCopyJson: () => void;
}

export function BatchSummary({
  stagedCount,
  busy,
  onPublish,
  onCopyJson,
}: BatchSummaryProps) {
  return (
    <div style={{ visibility: stagedCount > 0 ? 'visible' : 'hidden' }} className="flex items-center justify-between gap-2 rounded-2xl border border-emerald-400/25 bg-emerald-950/50 px-3 py-2 backdrop-blur-md">
      <div className="text-xs font-medium text-emerald-100">
        未送信 <span className="font-bold text-emerald-300">{stagedCount}件</span>
      </div>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={onCopyJson}
          className="rounded-full bg-white/10 px-3 py-1.5 text-xs font-semibold text-zinc-100 active:scale-95"
        >
          JSONコピー
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onPublish}
          className="rounded-full bg-emerald-500 px-3.5 py-1.5 text-xs font-bold text-zinc-950 shadow active:scale-95 disabled:opacity-50"
        >
          {busy ? '送信中…' : '確定してAIへ返す'}
        </button>
      </div>
    </div>
  );
}
