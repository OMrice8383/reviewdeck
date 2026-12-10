import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_REASON_CODES,
  type CardDetail,
  type ReasonCodeDef,
  type ScopeSummary,
} from '../../src/shared/types.js';
import { api, copyTextWithFallback, getSavedToken, setSavedToken } from './api.js';
import { TinderCard } from './components/TinderCard.js';
import { CommentBar } from './components/CommentBar.js';
import { RejectSheet } from './components/RejectSheet.js';
import { BatchSummary } from './components/BatchSummary.js';
import { ScopesView } from './components/ScopesView.js';
import { useAutoPublish, type ScopeRef } from './useAutoPublish.js';

export function App() {
  const [tab, setTab] = useState<'deck' | 'scopes'>('deck');
  const [cards, setCards] = useState<CardDetail[]>([]);
  const [scopes, setScopes] = useState<ScopeSummary[]>([]);
  const [reasonCodes, setReasonCodes] = useState<readonly ReasonCodeDef[]>(DEFAULT_REASON_CODES);
  const [filter, setFilter] = useState<{ project?: string; scope_key?: string }>({});
  const [comment, setComment] = useState('');
  const [useAsReference, setUseAsReference] = useState(false);
  const [rejectTarget, setRejectTarget] = useState<CardDetail | null>(null);
  const [undoStack, setUndoStack] = useState<CardDetail[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [needToken, setNeedToken] = useState(false);
  const [tokenDraft, setTokenDraft] = useState(() => getSavedToken());
  const [autoPublish, setAutoPublish] = useState(false);

  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 2800);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const refresh = useCallback(async () => {
    try {
      const [h, c, s, undoable] = await Promise.all([
        api.health(),
        api.listCards(filter, 'active'),
        api.listScopes(),
        api.listCards(filter, 'undoable'),
      ]);
      setReasonCodes(h.reason_codes);
      setAutoPublish(Boolean(h.auto_publish));
      setCards(c.cards);
      setUndoStack(undoable.cards.slice(0, 10));
      setScopes(s.scopes);
      setNeedToken(false);
    } catch (err) {
      if (err instanceof Error && err.message === 'UNAUTHORIZED') {
        setNeedToken(true);
      } else {
        showToast(err instanceof Error ? err.message : '読み込みに失敗しました');
      }
    }
  }, [filter, showToast]);

  useEffect(() => {
    setUndoStack([]);
    void refresh();
  }, [refresh]);

  // Preload next 2 cards' images for instant 0ms swipe feel
  useEffect(() => {
    const nextCards = cards.slice(1, 3);
    for (const c of nextCards) {
      for (const m of c.media) {
        if (m.kind !== 'video') {
          const img = new Image();
          img.src = `/media/${m.media_hash}`;
          if (m.before_media_hash) {
            const b = new Image();
            b.src = `/media/${m.before_media_hash}`;
          }
        }
      }
    }
  }, [cards]);

  const stagedCount = useMemo(() => {
    return scopes
      .filter(
        (s) =>
          (!filter.project || s.project === filter.project) &&
          (!filter.scope_key || s.scope_key === filter.scope_key),
      )
      .reduce((acc, s) => acc + s.staged_count, 0);
  }, [scopes, filter]);

  const topCard = cards[0];
  const nextCard = cards[1];

  const resetComment = () => {
    setComment('');
    setUseAsReference(false);
  };

  const handleLike = async (card: CardDetail) => {
    const draftComment = comment.trim();
    const refFlag = useAsReference;
    setCards((prev) => prev.filter((c) => c.id !== card.id));
    resetComment();
    try {
      await api.stageReview(card.id, {
        decision: 'approved',
        comment: draftComment || undefined,
        use_as_reference: refFlag,
      });
      setUndoStack((prev) => [card, ...prev].slice(0, 10));
      showToast(refFlag ? '♥ LIKE（お手本指定）しました' : '♥ LIKE しました');
      const s = await api.listScopes();
      setScopes(s.scopes);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '保存に失敗しました');
      void refresh();
    }
  };

  const handleRejectOpen = (card: CardDetail) => {
    setRejectTarget(card);
  };

  const handleRejectSubmit = async (payload: {
    reason_codes: string[];
    severity: 'must_fix' | 'minor';
    comment: string;
  }) => {
    if (!rejectTarget) return;
    const card = rejectTarget;
    setRejectTarget(null);
    setCards((prev) => prev.filter((c) => c.id !== card.id));
    resetComment();
    try {
      await api.stageReview(card.id, { decision: 'rejected', ...payload });
      setUndoStack((prev) => [card, ...prev].slice(0, 10));
      showToast('✕ 差し戻しを記録しました');
      const s = await api.listScopes();
      setScopes(s.scopes);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '保存に失敗しました');
      void refresh();
    }
  };

  const handleDefer = async (card: CardDetail) => {
    setCards((prev) => [...prev.filter((c) => c.id !== card.id), { ...card, status: 'deferred' }]);
    resetComment();
    try {
      await api.deferCard(card.id);
      showToast('⏸ あとでに回しました');
      const s = await api.listScopes();
      setScopes(s.scopes);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '保留に失敗しました');
      void refresh();
    }
  };

  const handleUndo = async () => {
    const last = undoStack[0];
    if (!last || busy) return;
    await undoCard(last);
  };

  const undoCard = async (last: CardDetail) => {
    setBusy(true);
    try {
      await api.undoReview(last.id);
      setUndoStack((prev) => prev.filter((card) => card.id !== last.id));
      setCards((prev) => [{ ...last, status: 'pending' }, ...prev.filter((card) => card.id !== last.id)]);
      showToast('↶ 1つ前に戻しました');
      const s = await api.listScopes();
      setScopes(s.scopes);
    } catch {
      showToast('元に戻せませんでした。未送信の状態を確認しています');
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const handlePublish = async (targetFilter = filter) => {
    setBusy(true);
    try {
      const res = await api.publishScope(targetFilter);
      setUndoStack([]);
      showToast(
        res.batches.length > 0
          ? `AIへ確定送信しました（不要メディア ${res.purged_media_count}件削除）`
          : '送信対象がありません',
      );
      await refresh();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '送信に失敗しました');
    } finally {
      setBusy(false);
    }
  };

  const publishReady = useCallback(
    async (targets: ScopeRef[]) => {
      const sent: ScopeRef[] = [];
      try {
        for (const t of targets) {
          const res = await api.publishScope(t);
          if (res.batches.length > 0) sent.push(t);
        }
        if (sent.length > 0) showToast('AIへ返しました');
      } catch (err) {
        showToast(err instanceof Error ? err.message : '送信に失敗しました');
      }
      await refresh();
      return sent;
    },
    [refresh, showToast],
  );

  const autoPublisher = useAutoPublish({ enabled: autoPublish, scopes, publish: publishReady });

  const handleCancelAutoPublish = async () => {
    const cancelled = autoPublisher.cancel();
    const last = undoStack.find((c) =>
      cancelled.some((s) => s.project === c.project && s.scope_key === c.scope_key),
    );
    if (last) await undoCard(last);
  };

  const handleCopyJson = async (targetFilter = filter) => {
    try {
      const res = await api.exportJson({ ...targetFilter, include_staged: true });
      const ok = await copyTextWithFallback(JSON.stringify(res.batches, null, 2));
      showToast(ok ? 'JSONをコピーしました' : 'コピーに失敗しました');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'JSON取得に失敗しました');
    }
  };

  return (
    <div className="safe-shell mx-auto flex h-[100dvh] w-full max-w-md flex-col px-3">
      {/* Slim Top Header */}
      <header className="flex items-center justify-between gap-2 pb-2">
        <button
          type="button"
          onClick={() => {
            if (filter.project) setFilter({});
            else setTab((t) => (t === 'deck' ? 'scopes' : 'deck'));
          }}
          className="flex items-center gap-1.5 rounded-full bg-white/8 px-3 py-1.5 text-xs font-bold text-white active:scale-95"
        >
          <span className="h-2 w-2 rounded-full bg-gradient-to-r from-rose-500 to-emerald-400" />
          <span>
            {filter.project ? `${filter.project} / ${filter.scope_key ?? 'すべて'} ✕` : 'ReviewDeck'}
          </span>
        </button>

        <div className="flex items-center gap-1 rounded-full bg-white/8 p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setTab('deck')}
            className={`rounded-full px-3 py-1 font-bold transition ${
              tab === 'deck' ? 'bg-white text-zinc-950' : 'text-zinc-400'
            }`}
          >
            デッキ ({cards.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('scopes')}
            className={`rounded-full px-3 py-1 font-bold transition ${
              tab === 'scopes' ? 'bg-white text-zinc-950' : 'text-zinc-400'
            }`}
          >
            案件 ({scopes.length})
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="relative flex min-h-0 flex-1 flex-col">
        {tab === 'deck' ? (
          topCard ? (
            <>
              <div className="relative min-h-0 flex-1">
                {nextCard && (
                  <div className="absolute inset-0">
                    <TinderCard
                      key={nextCard.id}
                      card={nextCard}
                      isTop={false}
                      onLike={() => {}}
                      onReject={() => {}}
                      onDefer={() => {}}
                    />
                  </div>
                )}
                <div className="relative h-full w-full">
                  <TinderCard
                    key={topCard.id}
                    card={topCard}
                    isTop
                    onLike={() => void handleLike(topCard)}
                    onReject={() => handleRejectOpen(topCard)}
                    onDefer={() => void handleDefer(topCard)}
                    onUndo={() => void handleUndo()}
                    canUndo={!busy && undoStack.length > 0}
                  />
                </div>
              </div>

              <CommentBar
                comment={comment}
                useAsReference={useAsReference}
                onCommentChange={setComment}
                onToggleReference={() => setUseAsReference((v) => !v)}
              />

              <div className="pt-2" hidden={autoPublish}>
                <BatchSummary
                  stagedCount={stagedCount}
                  busy={busy}
                  onPublish={() => void handlePublish()}
                  onCopyJson={() => void handleCopyJson()}
                />
              </div>
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-5 px-4 text-center">
              <div className="text-5xl">🎉</div>
              <div className="space-y-1">
                <h2 className="text-lg font-bold text-white">確認待ちカードはありません</h2>
                <p className="text-sm text-zinc-400">
                  {stagedCount > 0 && !autoPublish
                    ? '下のボタンで確定すると、AIへ返却してスクショを自動掃除します。'
                    : 'AIから新しいカードが届いたらここに表示されます。'}
                </p>
              </div>
              {undoStack.length > 0 && (
                <button type="button" disabled={busy} onClick={() => void handleUndo()} className="rounded-full bg-white/10 px-4 py-2 text-sm">
                  元に戻す
                </button>
              )}
              <div className="w-full" hidden={autoPublish}>
                <BatchSummary
                  stagedCount={stagedCount}
                  busy={busy}
                  onPublish={() => void handlePublish()}
                  onCopyJson={() => void handleCopyJson()}
                />
              </div>
              <button
                type="button"
                onClick={() => void refresh()}
                className="rounded-full bg-white/10 px-5 py-2 text-xs font-semibold text-zinc-200 active:scale-95"
              >
                再読み込み
              </button>
            </div>
          )
        ) : (
          <ScopesView
            scopes={scopes}
            onSelectScope={(project, scope_key) => {
              setFilter({ project, scope_key });
              setTab('deck');
            }}
            onPublishScope={(project, scope_key) => void handlePublish({ project, scope_key })}
            onCopyScopeJson={(project, scope_key) => void handleCopyJson({ project, scope_key })}
          />
        )}
      </main>

      {/* Reject Bottom Sheet */}
      <RejectSheet
        open={Boolean(rejectTarget)}
        initialComment={comment}
        reasonCodes={reasonCodes}
        onClose={() => setRejectTarget(null)}
        onSubmit={(payload) => void handleRejectSubmit(payload)}
      />

      {/* Optional Token Modal */}
      {needToken && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-5">
          <div className="w-full max-w-sm rounded-3xl border border-white/10 bg-zinc-900 p-5 space-y-4">
            <h3 className="text-base font-bold text-white">アクセス用トークンを入力</h3>
            <input
              type="password"
              value={tokenDraft}
              onChange={(e) => setTokenDraft(e.target.value)}
              placeholder="REVIEWDECK_TOKEN"
              className="w-full rounded-xl border border-white/15 bg-zinc-950 px-3 py-2.5 text-sm text-white outline-none"
            />
            <button
              type="button"
              onClick={() => {
                setSavedToken(tokenDraft);
                void refresh();
              }}
              className="w-full rounded-xl bg-emerald-500 py-2.5 text-sm font-bold text-zinc-950"
            >
              保存して接続
            </button>
          </div>
        </div>
      )}

      {autoPublisher.pending.length > 0 && (
        <div className="fixed inset-x-0 bottom-24 z-40 flex justify-center">
          <button
            type="button"
            onClick={() => void handleCancelAutoPublish()}
            className="rounded-full bg-zinc-800/95 px-5 py-2.5 text-sm font-bold text-white shadow-xl ring-1 ring-white/15 active:scale-95"
          >
            取り消す
          </button>
        </div>
      )}

      {/* Compact Toast */}
      {toast && (
        <div className="pointer-events-none fixed inset-x-0 top-14 z-50 mx-auto w-fit rounded-full bg-zinc-800/95 px-4 py-2 text-xs font-semibold text-white shadow-xl ring-1 ring-white/10">
          {toast}
        </div>
      )}
    </div>
  );
}
