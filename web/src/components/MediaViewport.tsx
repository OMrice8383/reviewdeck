import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CardMediaRecord } from '../../../src/shared/types.js';

interface MediaViewportProps {
  media: CardMediaRecord[];
  title: string;
  isActive?: boolean;
}

export function MediaViewport({ media, title, isActive = true }: MediaViewportProps) {
  const [index, setIndex] = useState(0);
  const [splitPct, setSplitPct] = useState(50);
  const [toggleMode, setToggleMode] = useState<'split' | 'before' | 'after'>('split');
  const [fullscreen, setFullscreen] = useState(false);
  const tapStartRef = useRef<{ x: number; y: number } | null>(null);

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

  const cycleMode = () => {
    setToggleMode((m) => (m === 'split' ? 'before' : m === 'before' ? 'after' : 'split'));
  };

  const handleEdgeDown = (e: React.PointerEvent<HTMLDivElement>) => {
    tapStartRef.current = { x: e.clientX, y: e.clientY };
  };

  const handleEdgeUp = (delta: -1 | 1) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (!tapStartRef.current) return;
    const dx = Math.abs(e.clientX - tapStartRef.current.x);
    const dy = Math.abs(e.clientY - tapStartRef.current.y);
    tapStartRef.current = null;
    if (dx < 8 && dy < 8) {
      setIndex((i) => Math.max(0, Math.min(media.length - 1, i + delta)));
    }
  };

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

    if (current.kind === 'compare' && beforeUrl) {
      const effectiveSplit = toggleMode === 'before' ? 100 : toggleMode === 'after' ? 0 : splitPct;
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

          {toggleMode === 'split' && (
            <div
              className="pointer-events-none absolute inset-y-0 z-10 w-0.5 bg-white/90 shadow-[0_0_8px_rgba(0,0,0,0.8)]"
              style={{ left: `${effectiveSplit}%` }}
            >
              <div className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/95 px-2 py-1 text-[10px] font-bold text-zinc-900 shadow">
                ◀ ▶
              </div>
            </div>
          )}

          {/* Labels */}
          <span className="pointer-events-none absolute left-3 top-6 rounded-full bg-black/65 px-2 py-0.5 text-[11px] font-medium text-zinc-200 backdrop-blur-sm">
            {toggleMode === 'after' ? '修正後' : '修正前'}
          </span>
          {toggleMode === 'split' && (
            <span className="pointer-events-none absolute right-20 top-6 rounded-full bg-emerald-500/80 px-2 py-0.5 text-[11px] font-semibold text-white backdrop-blur-sm">
              修正後
            </span>
          )}

          {/* Top-positioned compare slider bar clear of bottom text overlay */}
          <div
            data-no-swipe="true"
            onPointerDown={(e) => e.stopPropagation()}
            onPointerMove={(e) => e.stopPropagation()}
            onPointerUp={(e) => e.stopPropagation()}
            className="absolute inset-x-4 top-14 z-30 flex items-center gap-2 rounded-full bg-black/70 px-3 py-1.5 backdrop-blur-md"
          >
            <input
              type="range"
              aria-label="修正前後比較スライダー"
              min={0}
              max={100}
              value={effectiveSplit}
              onChange={(e) => {
                setToggleMode('split');
                setSplitPct(Number(e.target.value));
              }}
              className="h-1.5 flex-1 accent-emerald-400"
            />
            <button
              type="button"
              onClick={cycleMode}
              className="shrink-0 rounded-full bg-white/15 px-2.5 py-0.5 text-[11px] font-semibold text-white active:scale-95"
            >
              {toggleMode === 'split' ? '前/後切替' : toggleMode === 'before' ? '修正前' : '修正後'}
            </button>
          </div>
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

  return (
    <>
      <div className="relative h-full w-full overflow-hidden bg-black">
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

        {/* Tap-only edge zones: allow swipe drags through while switching media on quick tap */}
        {media.length > 1 && (
          <>
            <div
              data-testid="media-edge-prev"
              onPointerDown={handleEdgeDown}
              onPointerUp={handleEdgeUp(-1)}
              className="absolute inset-y-12 left-0 z-10 w-1/4"
            />
            <div
              data-testid="media-edge-next"
              onPointerDown={handleEdgeDown}
              onPointerUp={handleEdgeUp(1)}
              className="absolute inset-y-12 right-0 z-10 w-1/4"
            />
          </>
        )}

        <button
          type="button"
          aria-label="フルスクリーン拡大"
          data-no-swipe="true"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => setFullscreen(true)}
          className="absolute right-3 top-6 z-30 rounded-full bg-black/55 px-2.5 py-1 text-xs font-medium text-white backdrop-blur-sm active:scale-95"
        >
          {current.kind === 'video' ? '▶ 再生' : '⤢ 拡大'}
        </button>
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
            <div className="min-h-0 flex-1 overflow-auto p-2">{renderVisual(true)}</div>
          </div>,
          document.body,
        )}
    </>
  );
}
