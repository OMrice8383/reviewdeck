// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { TinderCard } from '../../web/src/components/TinderCard.js';
import { CommentBar } from '../../web/src/components/CommentBar.js';
import { RejectSheet } from '../../web/src/components/RejectSheet.js';
import { ScopesView } from '../../web/src/components/ScopesView.js';

afterEach(cleanup);

describe('Tinder mobile UI interactions', () => {
  it('supports pre-swipe comment + use_as_reference toggle and LIKE button', async () => {
    const onToggle = vi.fn();
    const onChange = vi.fn();
    render(
      <CommentBar
        comment=""
        useAsReference={false}
        onCommentChange={onChange}
        onToggleReference={onToggle}
      />,
    );
    const input = screen.getByPlaceholderText(/メモ/);
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '他もこの感じにして' } });
    expect(onChange).toHaveBeenCalledWith('他もこの感じにして');

    fireEvent.click(screen.getByRole('button', { name: /お手本/ }));
    expect(onToggle).toHaveBeenCalledTimes(1);

    const onLike = vi.fn();
    const card = {
      id: 'c1',
      project: 'deep-os',
      scope_key: 'pr:42',
      item_key: 'hero',
      version_num: 1,
      revision: 'abc1234',
      title: 'トップ画面の余白',
      plain_summary: 'ボタンが見やすくなりました',
      checklist: ['文字が切れていないか'],
      preview_url: 'http://dev-server:3000',
      meta: { pr_number: 42 },
      status: 'pending' as const,
      media: [],
      created_at: '2026-11-30T00:00:00Z',
    };
    render(<TinderCard card={card} isTop onLike={onLike} onReject={() => {}} onDefer={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /LIKE/i }));
    await waitFor(() => expect(onLike).toHaveBeenCalledTimes(1));
  });

  it('does NOT trigger card swipe when dragging Before/After comparison slider (Review Focus #1)', () => {
    const onLike = vi.fn();
    const onReject = vi.fn();
    const card = {
      id: 'c2',
      project: 'deep-os',
      scope_key: 'pr:42',
      item_key: 'cmp',
      version_num: 1,
      revision: 'abc1234',
      title: '前後比較',
      checklist: [],
      meta: {},
      status: 'pending' as const,
      media: [
        {
          id: 'm1',
          sort_order: 0,
          kind: 'compare' as const,
          media_hash: 'a'.repeat(64),
          before_media_hash: 'b'.repeat(64),
          mime_type: 'image/png',
        },
      ],
      created_at: '2026-11-30T00:00:00Z',
    };
    render(<TinderCard card={card} isTop onLike={onLike} onReject={onReject} onDefer={() => {}} />);
    const slider = screen.getByRole('slider', { name: /比較/ });
    fireEvent.pointerDown(slider, { clientX: 50, clientY: 100 });
    fireEvent.pointerMove(slider, { clientX: 250, clientY: 100 });
    fireEvent.pointerUp(slider, { clientX: 250, clientY: 100 });
    expect(onLike).not.toHaveBeenCalled();
    expect(onReject).not.toHaveBeenCalled();
  });

  it('submits RejectSheet in 2 taps with preset reason chips + optional comment', () => {
    const onSubmit = vi.fn();
    render(<RejectSheet open initialComment="" onClose={() => {}} onSubmit={onSubmit} />);
    fireEvent.click(screen.getByRole('button', { name: /レイアウト崩れ/ }));
    fireEvent.click(screen.getByRole('button', { name: /差し戻しを確定/ }));
    expect(onSubmit).toHaveBeenCalledWith({
      reason_codes: ['layout'],
      severity: 'must_fix',
      comment: '',
    });
  });

  it('applies touch-none on swipe card (Critical #1), portals fullscreen to body (Important #3), and allows swiping from edge on multi-media cards (Important #2)', async () => {
    const onLike = vi.fn();
    const card = {
      id: 'c3',
      project: 'deep-os',
      scope_key: 'pr:42',
      item_key: 'multi',
      version_num: 1,
      revision: 'abc1234',
      title: '複数メディア',
      checklist: [],
      meta: {},
      status: 'pending' as const,
      media: [
        { id: 'm1', sort_order: 0, kind: 'image' as const, media_hash: 'a'.repeat(64), mime_type: 'image/png' },
        { id: 'm2', sort_order: 1, kind: 'video' as const, media_hash: 'b'.repeat(64), mime_type: 'video/mp4' },
      ],
      created_at: '2026-11-30T00:00:00Z',
    };

    const { container } = render(
      <TinderCard card={card} isTop onLike={onLike} onReject={() => {}} onDefer={() => {}} />,
    );
    const swipeSurface = container.querySelector('[data-swipe-surface="true"]');
    expect(swipeSurface?.className).toContain('touch-none');

    // Fullscreen modal must portal directly under document.body (outside transformed card)
    fireEvent.click(screen.getByRole('button', { name: /フルスクリーン拡大/ }));
    const closeBtn = screen.getByRole('button', { name: '閉じる' });
    expect(swipeSurface?.contains(closeBtn)).toBe(false);
    fireEvent.click(closeBtn);

    // Dragging starting on the left side of a multi-media card must still trigger LIKE swipe
    const dispatchPointer = (type: string, x: number, y: number) => {
      const ev = new Event(type, { bubbles: true });
      Object.defineProperties(ev, {
        clientX: { value: x },
        clientY: { value: y },
        pointerId: { value: 1 },
      });
      fireEvent(swipeSurface!, ev);
    };
    dispatchPointer('pointerdown', 20, 150);
    dispatchPointer('pointermove', 160, 150);
    dispatchPointer('pointerup', 160, 150);
    await waitFor(() => expect(onLike).toHaveBeenCalledTimes(1));
  });

  it('moves through multiple images Tinder-style: tap right half = next, left half = prev, stops at ends', () => {
    const onLike = vi.fn();
    const onReject = vi.fn();
    const card = {
      id: 'c4',
      project: 'deep-os',
      scope_key: 'pr:42',
      item_key: 'gallery',
      version_num: 1,
      revision: 'abc1234',
      title: 'ギャラリー',
      checklist: [],
      meta: {},
      status: 'pending' as const,
      media: [
        { id: 'm1', sort_order: 0, kind: 'image' as const, media_hash: 'a'.repeat(64), mime_type: 'image/png', label: '1枚目' },
        { id: 'm2', sort_order: 1, kind: 'image' as const, media_hash: 'b'.repeat(64), mime_type: 'image/png', label: '2枚目' },
        { id: 'm3', sort_order: 2, kind: 'image' as const, media_hash: 'c'.repeat(64), mime_type: 'image/png', label: '3枚目' },
      ],
      created_at: '2026-11-30T00:00:00Z',
    };
    const { container } = render(
      <TinderCard card={card} isTop onLike={onLike} onReject={onReject} onDefer={() => {}} />,
    );
    const surface = container.querySelector('[data-swipe-surface="true"]') as HTMLElement;
    surface.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: 300, bottom: 500, width: 300, height: 500, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;

    const tap = (x: number) => {
      for (const type of ['pointerdown', 'pointerup']) {
        const ev = new Event(type, { bubbles: true });
        Object.defineProperties(ev, {
          clientX: { value: x },
          clientY: { value: 200 },
          pointerId: { value: 1 },
        });
        fireEvent(surface, ev);
      }
    };
    const shown = () => screen.getByRole('img').getAttribute('alt');

    expect(shown()).toBe('1枚目');
    tap(250);
    expect(shown()).toBe('2枚目');
    tap(250);
    expect(shown()).toBe('3枚目');
    tap(250); // last image: stays
    expect(shown()).toBe('3枚目');
    tap(50);
    expect(shown()).toBe('2枚目');
    tap(50);
    tap(50); // first image: stays
    expect(shown()).toBe('1枚目');
    expect(onLike).not.toHaveBeenCalled();
    expect(onReject).not.toHaveBeenCalled();
  });

  it('keeps JSONコピー button available in ScopesView even after staged_count becomes 0 (Important #6)', () => {
    const onCopy = vi.fn();
    render(
      <ScopesView
        scopes={[
          {
            project: 'deep-os',
            scope_key: 'pr:42',
            meta: {},
            pending_count: 0,
            deferred_count: 0,
            staged_count: 0,
            approved_count: 3,
            rejected_count: 1,
            latest_revision: 'abc1234',
            recent_conclusions: [],
          },
        ]}
        onSelectScope={() => {}}
        onPublishScope={() => {}}
        onCopyScopeJson={onCopy}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /JSONコピー/ }));
    expect(onCopy).toHaveBeenCalledWith('deep-os', 'pr:42');
  });
});

describe('swipe directions', () => {
  const card = {
    id: 'c9',
    project: 'demo',
    scope_key: 'pr:9',
    item_key: 'swipe',
    version_num: 1,
    revision: 'abc1234',
    title: 'スワイプ',
    checklist: [],
    meta: {},
    status: 'pending' as const,
    media: [],
    created_at: '2026-11-30T00:00:00Z',
  };
  const drag = (surface: Element, pointerType: string, dx: number) => {
    for (const [type, x] of [['pointerdown', 150], ['pointermove', 150 + dx / 2], ['pointermove', 150 + dx], ['pointerup', 150 + dx]] as const) {
      const ev = new Event(type, { bubbles: true });
      Object.defineProperties(ev, { clientX: { value: x }, clientY: { value: 200 }, pointerId: { value: 7 }, pointerType: { value: pointerType } });
      fireEvent(surface, ev);
    }
  };

  it.each(['touch', 'mouse'])('%s: right = LIKE, left = BAD, short drag = nothing', async (pointerType) => {
    const onLike = vi.fn();
    const onReject = vi.fn();
    const { container } = render(<TinderCard card={card} isTop onLike={onLike} onReject={onReject} onDefer={() => {}} />);
    const surface = container.querySelector('[data-swipe-surface="true"]')!;
    drag(surface, pointerType, 60);
    await new Promise((r) => setTimeout(r, 250));
    expect(onLike).not.toHaveBeenCalled();
    expect(onReject).not.toHaveBeenCalled();
    drag(surface, pointerType, 140);
    await waitFor(() => expect(onLike).toHaveBeenCalledTimes(1));
    drag(surface, pointerType, -140);
    await waitFor(() => expect(onReject).toHaveBeenCalledTimes(1));
  });

  it('keeps an invisible action bar on the card behind so its caption stays hidden under the buttons', () => {
    const { container } = render(<TinderCard card={card} isTop={false} onLike={() => {}} onReject={() => {}} onDefer={() => {}} />);
    const bar = container.querySelector('[aria-hidden="true"]');
    expect(bar?.className).toContain('invisible');
    expect(screen.queryByRole('button', { name: /LIKE/ })).toBeNull();
  });
});
