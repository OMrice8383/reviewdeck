import { useState } from 'react';

interface CommentBarProps {
  comment: string;
  useAsReference: boolean;
  onCommentChange: (value: string) => void;
  onToggleReference: () => void;
}

export function CommentBar({
  comment,
  useAsReference,
  onCommentChange,
  onToggleReference,
}: CommentBarProps) {
  const [focused, setFocused] = useState(false);
  const expanded = focused || comment.trim().length > 0 || useAsReference;

  return (
    <div className="w-full space-y-1.5 pt-2">
      {expanded && (
        <div className="flex items-center justify-between gap-2 px-1">
          <button
            type="button"
            onClick={onToggleReference}
            className={`rounded-full px-3 py-1 text-xs font-semibold transition active:scale-95 ${
              useAsReference
                ? 'bg-amber-400 text-zinc-950 shadow'
                : 'bg-white/10 text-amber-200 hover:bg-white/15'
            }`}
          >
            ★ 他もこの感じに揃えて（お手本指定）
          </button>
          {comment && (
            <button
              type="button"
              onClick={() => onCommentChange('')}
              className="text-xs text-zinc-400"
            >
              クリア
            </button>
          )}
        </div>
      )}

      <div className="flex items-center gap-2 rounded-full border border-white/12 bg-zinc-900/90 px-3.5 py-2 focus-within:border-emerald-400/60">
        <span className="text-sm opacity-70">💬</span>
        <input
          type="text"
          value={comment}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onChange={(e) => onCommentChange(e.target.value)}
          placeholder="ひとことメモを書いてから LIKE / BAD（空でもOK）"
          className="w-full bg-transparent text-sm text-white placeholder-zinc-500 outline-none"
        />
      </div>
    </div>
  );
}
