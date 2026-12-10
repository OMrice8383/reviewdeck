import { useEffect, useRef, useState } from 'react';
import type { CardDetail } from '../../../src/shared/types.js';
import { MediaViewport } from './MediaViewport.js';

interface TinderCardProps {
  card: CardDetail;
  isTop: boolean;
  onLike: () => void;
  onReject: () => void;
  onDefer: () => void;
  onUndo?: () => void;
  canUndo?: boolean;
}

const SWIPE_X_THRESHOLD = 95;
const SWIPE_UP_THRESHOLD = -105;
const TAP_SLOP = 8;

export function TinderCard({
  card,
  isTop,
  onLike,
  onReject,
  onDefer,
  onUndo,
  canUndo,
}: TinderCardProps) {
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [flyOut, setFlyOut] = useState<'right' | 'left' | 'up' | null>(null);
  const [showInfo, setShowInfo] = useState(false);
  const [mediaIndex, setMediaIndex] = useState(0);
  const startRef = useRef<{ x: number; y: number; pointerId: number } | null>(null);
  const offsetRef = useRef({ x: 0, y: 0 });
  const flyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (flyTimerRef.current) clearTimeout(flyTimerRef.current);
    };
  }, []);

  const isIgnoredTarget = (target: EventTarget | null): boolean => {
    if (!(target instanceof Element)) return false;
    return Boolean(target.closest('[data-no-swipe="true"], button, a, input, textarea'));
  };

  const triggerAction = (dir: 'right' | 'left' | 'up', cb: () => void) => {
    if (flyOut) return;
    setFlyOut(dir);
    flyTimerRef.current = setTimeout(() => {
      cb();
      setFlyOut(null);
      offsetRef.current = { x: 0, y: 0 };
      setOffset({ x: 0, y: 0 });
    }, 180);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isTop || flyOut || isIgnoredTarget(e.target)) return;
    startRef.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
    offsetRef.current = { x: 0, y: 0 };
    setDragging(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore in jsdom / unsupported environments
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!startRef.current || e.pointerId !== startRef.current.pointerId) return;
    const next = {
      x: e.clientX - startRef.current.x,
      y: e.clientY - startRef.current.y,
    };
    offsetRef.current = next;
    setOffset(next);
  };

  const handlePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!startRef.current || e.pointerId !== startRef.current.pointerId) return;
    setDragging(false);
    startRef.current = null;
    const finalOffset = offsetRef.current;

    // Tinder-style tap: right half = next image, left half = previous (stops at both ends)
    if (Math.abs(finalOffset.x) < TAP_SLOP && Math.abs(finalOffset.y) < TAP_SLOP) {
      offsetRef.current = { x: 0, y: 0 };
      setOffset({ x: 0, y: 0 });
      if (card.media.length > 1) {
        const rect = e.currentTarget.getBoundingClientRect();
        const delta = e.clientX - rect.left >= rect.width / 2 ? 1 : -1;
        setMediaIndex((i) => Math.max(0, Math.min(card.media.length - 1, i + delta)));
      }
      return;
    }

    if (finalOffset.x >= SWIPE_X_THRESHOLD) {
      triggerAction('right', onLike);
    } else if (finalOffset.x <= -SWIPE_X_THRESHOLD) {
      triggerAction('left', onReject);
    } else if (finalOffset.y <= SWIPE_UP_THRESHOLD && Math.abs(finalOffset.x) < SWIPE_X_THRESHOLD) {
      triggerAction('up', onDefer);
    } else {
      offsetRef.current = { x: 0, y: 0 };
      setOffset({ x: 0, y: 0 });
    }
  };

  const tx = flyOut === 'right' ? 460 : flyOut === 'left' ? -460 : offset.x;
  const ty = flyOut === 'up' ? -520 : offset.y;
  const rotate = tx * 0.05;

  const likeOpacity = flyOut === 'right' ? 1 : Math.min(1, Math.max(0, (offset.x - 20) / 80));
  const nopeOpacity = flyOut === 'left' ? 1 : Math.min(1, Math.max(0, (-offset.x - 20) / 80));
  const deferOpacity = flyOut === 'up' ? 1 : Math.min(1, Math.max(0, (-offset.y - 30) / 80));

  return (
    <div
      className={`flex h-full w-full flex-col ${isTop ? 'z-20' : 'pointer-events-none z-10'}`}
    >
      {/* Physical swipeable Tinder card */}
      <div
        data-swipe-surface="true"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        style={{
          transform: isTop
            ? `translate3d(${tx}px, ${ty}px, 0) rotate(${rotate}deg)`
            : 'scale(0.95) translateY(10px)',
          transition: dragging ? 'none' : 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms',
          opacity: isTop ? 1 : 0.65,
        }}
        className="relative min-h-0 flex-1 touch-none overflow-hidden rounded-[28px] border border-white/10 bg-zinc-900 shadow-[0_18px_50px_rgba(0,0,0,0.65)] select-none"
      >
        <MediaViewport media={card.media} title={card.title} isActive={isTop} index={mediaIndex} />

        {/* Tinder-style LIKE / NOPE / あとで stamps */}
        {likeOpacity > 0.02 && (
          <div
            style={{ opacity: likeOpacity }}
            className="pointer-events-none absolute left-5 top-10 z-30 -rotate-12 rounded-xl border-4 border-emerald-400 bg-emerald-950/50 px-3.5 py-1 text-2xl font-black tracking-widest text-emerald-400 shadow-lg"
          >
            LIKE
          </div>
        )}
        {nopeOpacity > 0.02 && (
          <div
            style={{ opacity: nopeOpacity }}
            className="pointer-events-none absolute right-5 top-10 z-30 rotate-12 rounded-xl border-4 border-rose-500 bg-rose-950/50 px-3.5 py-1 text-2xl font-black tracking-widest text-rose-500 shadow-lg"
          >
            NOPE
          </div>
        )}
        {deferOpacity > 0.02 && (
          <div
            style={{ opacity: deferOpacity }}
            className="pointer-events-none absolute inset-x-0 top-12 z-30 mx-auto w-fit rounded-xl border-4 border-sky-400 bg-sky-950/60 px-4 py-1 text-xl font-black tracking-wider text-sky-300 shadow-lg"
          >
            あとで
          </div>
        )}

        {/* Bottom Tinder gradient overlay */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/95 via-black/75 to-transparent px-4 pb-4 pt-14">
          <div className="pointer-events-auto space-y-1.5">
            {card.previous_conclusion && (
              <div className="inline-flex max-w-full items-center gap-1 rounded-full bg-amber-500/20 px-2.5 py-0.5 text-[11px] font-medium text-amber-200 ring-1 ring-amber-400/30">
                <span className="shrink-0 font-bold">v{card.version_num} 前回:</span>
                <span className="truncate">{card.previous_conclusion}</span>
              </div>
            )}

            <div className="flex items-start justify-between gap-2">
              <h2 className="line-clamp-2 text-lg font-bold leading-snug text-white drop-shadow">
                {card.title}
              </h2>
              {card.preview_url && (
                <a
                  href={card.preview_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-no-swipe="true"
                  className="shrink-0 rounded-full bg-white/15 px-3 py-1 text-xs font-semibold text-white backdrop-blur-md active:scale-95"
                >
                  実機 ↗
                </a>
              )}
            </div>

            {card.plain_summary && (
              <p className="line-clamp-2 text-sm leading-relaxed text-zinc-200/95">
                {card.plain_summary}
              </p>
            )}

            <div className="flex items-center justify-between pt-0.5 text-[11px] text-zinc-400">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="rounded-md bg-white/10 px-1.5 py-0.5 font-medium text-zinc-200">
                  {card.project}
                </span>
                <span className="max-w-full truncate" title={card.scope_key}>{card.scope_key}</span>
                <span>· v{card.version_num}</span>
                <span className="font-mono text-zinc-400">{card.revision.slice(0, 7)}</span>
              </div>
              <button
                type="button"
                aria-label="詳細を表示"
                data-no-swipe="true"
                onClick={() => setShowInfo(true)}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/15 text-xs font-bold text-white active:scale-90"
              >
                i
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Tinder-style circular floating action bar. The card behind keeps an invisible copy so both cards
          have the same height and its caption does not show through under the buttons. */}
      <div aria-hidden={!isTop} className={`flex items-center justify-center gap-5 pt-3 ${isTop ? '' : 'invisible'}`}>
        {onUndo && (
          <button
            type="button"
            aria-label="元に戻す"
            disabled={!canUndo}
            onClick={onUndo}
            className="flex h-11 w-11 items-center justify-center rounded-full border border-amber-400/30 bg-zinc-900 text-lg text-amber-400 shadow-lg transition active:scale-90 disabled:opacity-30"
          >
            ↶
          </button>
        )}
        <button
          type="button"
          aria-label="BAD / 差し戻し"
          onClick={() => triggerAction('left', onReject)}
          className="flex h-14 w-14 items-center justify-center rounded-full border border-rose-500/40 bg-zinc-900 text-2xl font-bold text-rose-500 shadow-[0_8px_24px_rgba(244,63,94,0.25)] transition active:scale-90"
        >
          ✕
        </button>
        <button
          type="button"
          aria-label="あとで"
          onClick={() => triggerAction('up', onDefer)}
          className="flex h-11 w-11 items-center justify-center rounded-full border border-sky-400/35 bg-zinc-900 text-base text-sky-400 shadow-lg transition active:scale-90"
        >
          ⏸
        </button>
        <button
          type="button"
          aria-label="LIKE / 承認"
          onClick={() => triggerAction('right', onLike)}
          className="flex h-14 w-14 items-center justify-center rounded-full border border-emerald-400/40 bg-zinc-900 text-2xl text-emerald-400 shadow-[0_8px_24px_rgba(16,185,129,0.25)] transition active:scale-90"
        >
          ♥
        </button>
      </div>

      {/* Expandable detail / checklist sheet */}
      {showInfo && (
        <div
          data-no-swipe="true"
          className="fixed inset-0 z-50 flex items-end bg-black/70 backdrop-blur-xs"
          onClick={() => setShowInfo(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="max-h-full w-full max-w-md mx-auto overflow-y-auto [overflow-wrap:anywhere] rounded-t-3xl border-t border-white/10 bg-zinc-900 p-5 pb-8 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white">{card.title}</h3>
              <button
                type="button"
                onClick={() => setShowInfo(false)}
                className="rounded-full bg-white/10 px-3 py-1 text-xs text-zinc-200"
              >
                閉じる
              </button>
            </div>
            {card.plain_summary && <p className="text-sm text-zinc-200">{card.plain_summary}</p>}
            {card.checklist.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-zinc-400">確認ポイント</p>
                <ul className="space-y-1 text-sm text-zinc-100">
                  {card.checklist.map((item, idx) => (
                    <li key={idx} className="flex gap-2">
                      <span className="text-emerald-400">•</span>
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="rounded-2xl bg-black/40 p-3 text-xs text-zinc-400 space-y-1 font-mono">
              <div>item: {card.item_key} (v{card.version_num})</div>
              <div>revision: {card.revision}</div>
              {card.meta.assignee && <div>assignee: {card.meta.assignee}</div>}
              {card.meta.branch && <div>branch: {card.meta.branch}</div>}
              {card.meta.source_host && <div>host: {card.meta.source_host}</div>}
              {card.meta.pr_url && /^https?:\/\//i.test(card.meta.pr_url) && (
                <a
                  href={card.meta.pr_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="block text-sky-400 underline"
                >
                  PR を開く ↗
                </a>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
