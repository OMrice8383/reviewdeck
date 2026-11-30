import { useEffect, useState } from 'react';
import {
  DEFAULT_REASON_CODES,
  type ReasonCodeDef,
  type ReviewSeverity,
} from '../../../src/shared/types.js';

interface RejectSheetProps {
  open: boolean;
  initialComment: string;
  reasonCodes?: readonly ReasonCodeDef[];
  onClose: () => void;
  onSubmit: (payload: {
    reason_codes: string[];
    severity: ReviewSeverity;
    comment: string;
  }) => void;
}

export function RejectSheet({
  open,
  initialComment,
  reasonCodes = DEFAULT_REASON_CODES,
  onClose,
  onSubmit,
}: RejectSheetProps) {
  const [selected, setSelected] = useState<string[]>([]);
  const [severity, setSeverity] = useState<ReviewSeverity>('must_fix');
  const [comment, setComment] = useState(initialComment);

  useEffect(() => {
    if (open) {
      setSelected([]);
      setSeverity('must_fix');
      setComment(initialComment);
    }
  }, [open, initialComment]);

  if (!open) return null;

  const toggle = (code: string) => {
    setSelected((prev) => (prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]));
  };

  const canSubmit = selected.length > 0 || comment.trim().length > 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end bg-black/70 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="mx-auto w-full max-w-md rounded-t-3xl border-t border-white/10 bg-zinc-900 p-5 pb-8 space-y-4"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-rose-400">どこが気になりましたか？</h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full bg-white/10 px-3 py-1 text-xs text-zinc-300"
          >
            キャンセル
          </button>
        </div>

        <div className="flex flex-wrap gap-2">
          {reasonCodes.map((r) => {
            const active = selected.includes(r.code);
            return (
              <button
                key={r.code}
                type="button"
                onClick={() => toggle(r.code)}
                className={`rounded-full px-3.5 py-2 text-xs font-semibold transition active:scale-95 ${
                  active
                    ? 'bg-rose-500 text-white shadow-md shadow-rose-500/30'
                    : 'bg-zinc-800 text-zinc-200 ring-1 ring-white/10'
                }`}
              >
                {r.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2 text-xs">
          <span className="text-zinc-400">優先度:</span>
          <button
            type="button"
            onClick={() => setSeverity('must_fix')}
            className={`rounded-full px-3 py-1 font-semibold ${
              severity === 'must_fix' ? 'bg-rose-500/25 text-rose-300 ring-1 ring-rose-400/40' : 'bg-zinc-800 text-zinc-400'
            }`}
          >
            修正必須
          </button>
          <button
            type="button"
            onClick={() => setSeverity('minor')}
            className={`rounded-full px-3 py-1 font-semibold ${
              severity === 'minor' ? 'bg-amber-500/25 text-amber-200 ring-1 ring-amber-400/40' : 'bg-zinc-800 text-zinc-400'
            }`}
          >
            軽微・できれば
          </button>
        </div>

        <textarea
          rows={2}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          placeholder="自由記述・音声入力（任意：例「右端の余白を広げてほしい」）"
          className="w-full rounded-2xl border border-white/10 bg-zinc-950 p-3 text-sm text-white placeholder-zinc-500 outline-none focus:border-rose-400"
        />

        <button
          type="button"
          disabled={!canSubmit}
          onClick={() =>
            onSubmit({
              reason_codes: selected,
              severity,
              comment: comment.trim(),
            })
          }
          className="w-full rounded-2xl bg-rose-500 py-3.5 text-sm font-bold text-white shadow-lg shadow-rose-500/25 transition active:scale-[0.98] disabled:opacity-40"
        >
          差し戻しを確定
        </button>
      </div>
    </div>
  );
}
