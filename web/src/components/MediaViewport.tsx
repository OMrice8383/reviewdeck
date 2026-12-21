import { useState } from 'react';
import { createPortal } from 'react-dom';
import type { CardMediaRecord } from '../../../src/shared/types.js';

interface MediaViewportProps {
  media: CardMediaRecord[];
  title: string;
  isActive?: boolean;
  /** Currently shown media index (controlled by the card's tap handling). */
  index?: number;
}

type CompareMode = 'split' | 'before' | 'after';

// Nothing inside the card uses backdrop-filter: iOS Safari does not paint the contents of a
// backdrop-filter element that sits inside the card's rounded, overflow-hidden, transformed box,
// which made the before/after bar, its labels and the zoom button disappear on the phone.
const stopSwipe = {
  'data-no-swipe': 'true',
  onPointerDown: (e: React.PointerEvent) => e.stopPropagation(),
  onPointerMove: (e: React.PointerEvent) => e.stopPropagation(),
  onPointerUp: (e: React.PointerEvent) => e.stopPropagation(),
} as const;

function CompareBar({
  mode,
  split,
  onMode,
  onSplit,
  onZoom,
}: {
  mode: CompareMode;
  split: number;
  onMode: (m: CompareMode) => void;
  onSplit: (v: number) => void;
  onZoom?: () => void;
}) {
  const chip = (target: 'before' | 'after', label: string, on: string) => (
    <button
      type="button"
      aria-pressed={mode === target}
      onClick={() => onMode(mode === target ? 'split' : target)}
      className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-bold active:scale-95 ${
        mode === target ? on : 'bg-white/10 text-zinc-200'
      }`}
    >
      {label}
    </button>
  );
  const value = mode === 'before' ? 100 : mode === 'after' ? 0 : split;
  return (
    <div {...stopSwipe} data-compare-bar="true" className="flex items-center gap-2 bg-zinc-950 px-3 py-2">
      {chip('before', '修正前', 'bg-white text-zinc-950')}
      <input
        type="range"
        aria-label="修正前後比較スライダー"
        min={0}
        max={100}
        value={value}
        onChange={(e) => {
          onMode('split');
          onSplit(Number(e.target.value));
        }}
        className="h-1.5 min-w-0 flex-1 accent-emerald-400"
      />
      {chip('after', '修正後', 'bg-emerald-500 text-zinc-950')}
      {onZoom && (
        <button
          type="button"
          aria-label="フルスクリーン拡大"
          onClick={onZoom}
          className="shrink-0 rounded-full bg-white/10 px-2.5 py-0.5 text-base font-semibold text-white active:scale-95"
        >
          ⤢
        </button>
      )}
    </div>
  );
}

export function MediaViewport({ media, title, isActive = true, index = 0 }: MediaViewportProps) {
  const [splitPct, setSplitPct] = useState(50);
  const [mode, setMode] = useState<CompareMode>('split');
  const [fullscreen, setFullscreen] = useState(false);

  const safeIndex = Math.min(index, Math.max(0, media.length - 1));
  const current = media[safeIndex];

  if (!current) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-zinc-800 via-zinc-900 to-zinc-950 p-6 text-center">
        <div className="space-y-2">
          <div className="text-3xl opacity-50">🃏</div>
          <p className="text-sm text-zinc-400">画像・動画なし（テキスト確認カード）</p>
        </div>
      </div>
    );
  }

  const mainUrl = `/media/${current.media_hash}`;
  const beforeUrl = current.before_media_hash ? `/media/${current.before_media_hash}` : undefined;
  const isCompare = current.kind === 'compare' && Boolean(beforeUrl);

  const renderVisual = (isZoomed: boolean) => {
    if (current.kind === 'video') {
      const shouldAutoPlay = isZoomed || (isActive && !fullscreen);
      return (
        <video
          src={mainUrl}
          className="h-full w-full object-contain bg-black"
          playsInline
          muted={!isZoomed}
          loop={!isZoomed}
          autoPlay={shouldAutoPlay}
          controls={isZoomed}
          data-no-swipe={isZoomed ? 'true' : undefined}
        />
      );
    }

    if (isCompare) {
      const effectiveSplit = mode === 'before' ? 100 : mode === 'after' ? 0 : splitPct;
      return (
        <div className="relative h-full w-full select-none bg-black">
          <img
            src={mainUrl}
            alt={`${title} (修正後)`}
            draggable={false}
            className="h-full w-full object-contain"
          />
          <div
            className="pointer-events-none absolute inset-0 overflow-hidden"
            style={{ clipPath: `inset(0 ${100 - effectiveSplit}% 0 0)` }}
          >
            <img
              src={beforeUrl}
              alt={`${title} (修正前)`}
              draggable={false}
              className="h-full w-full object-contain"
            />
          </div>

          {mode === 'split' && (
            <div
              className="pointer-events-none absolute inset-y-0 z-10 w-0.5 bg-white/90 shadow-[0_0_8px_rgba(0,0,0,0.8)]"
              style={{ left: `${effectiveSplit}%` }}
            >
              <div className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/95 px-2 py-1 text-[10px] font-bold text-zinc-900 shadow">
                ◀ ▶
              </div>
            </div>
          )}
        </div>
      );
    }

    return (
      <img
        src={mainUrl}
        alt={current.label || title}
        draggable={false}
        className="h-full w-full object-contain bg-black"
      />
    );
  };

  const compareBar = (withZoom: boolean) => (
    <CompareBar
      mode={mode}
      split={splitPct}
      onMode={setMode}
      onSplit={setSplitPct}
      onZoom={withZoom ? () => setFullscreen(true) : undefined}
    />
  );

  return (
    <>
      <div className="flex h-full w-full flex-col bg-black">
        {isCompare && compareBar(true)}
        <div className="relative min-h-0 flex-1 overflow-hidden">
          {/* Tinder-style top segment indicators */}
          {media.length > 1 && (
            <div className="pointer-events-none absolute inset-x-3 top-2.5 z-20 flex gap-1.5">
              {media.map((m, i) => (
                <div
                  key={m.id}
                  className={`h-1 flex-1 rounded-full transition-colors ${
                    i === safeIndex ? 'bg-white shadow' : 'bg-white/30'
                  }`}
                />
              ))}
            </div>
          )}

          {renderVisual(false)}

          {!isCompare && (
            <button
              type="button"
              aria-label="フルスクリーン拡大"
              data-no-swipe="true"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => setFullscreen(true)}
              className="absolute right-3 top-6 z-30 rounded-full bg-black/75 px-2.5 py-1 text-xs font-medium text-white ring-1 ring-white/15 active:scale-95"
            >
              {current.kind === 'video' ? '▶ 再生' : '⤢ 拡大'}
            </button>
          )}
        </div>
      </div>

      {fullscreen &&
        createPortal(
          <div
            data-no-swipe="true"
            onPointerDown={(e) => e.stopPropagation()}
            className="fixed inset-0 z-50 flex flex-col bg-black/95 safe-shell"
          >
            <div className="flex items-center justify-between px-4 py-2">
              <span className="truncate text-sm font-semibold text-white">{current.label || title}</span>
              <button
                type="button"
                onClick={() => setFullscreen(false)}
                className="rounded-full bg-white/15 px-3 py-1 text-sm font-semibold text-white"
              >
                閉じる
              </button>
            </div>
            {isCompare && compareBar(false)}
            <div className="min-h-0 flex-1 overflow-auto p-2">{renderVisual(true)}</div>
          </div>,
          document.body,
        )}
    </>
  );
}
