// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { TinderCard } from '../../web/src/components/TinderCard.js';

afterEach(cleanup);

describe('before/after card on a phone', () => {
  const compareCard = {
    id: 'c10',
    project: 'demo',
    scope_key: 'pr:10',
    item_key: 'compare',
    version_num: 1,
    revision: 'abc1234',
    title: '前後比較',
    checklist: [],
    preview_url: 'http://dev-server:3000',
    meta: {},
    status: 'pending' as const,
    media: [{ id: 'm1', sort_order: 0, kind: 'compare' as const, media_hash: 'a'.repeat(64), before_media_hash: 'b'.repeat(64), mime_type: 'image/png' }],
    created_at: '2026-12-17T00:00:00Z',
  };

  it('keeps the before/after bar out of the image and free of backdrop-filter, which iOS Safari does not paint inside the card', () => {
    const { container } = render(<TinderCard card={compareCard} isTop onLike={() => {}} onReject={() => {}} onDefer={() => {}} />);
    const surface = container.querySelector('[data-swipe-surface="true"]')!;
    const bar = surface.querySelector('[data-compare-bar="true"]')!;
    expect(bar).toBeTruthy();
    // The bar sits above the image, not stacked on top of it.
    expect(bar.contains(screen.getByAltText(/修正後/))).toBe(false);
    expect(bar.compareDocumentPosition(screen.getByAltText(/修正後/)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(bar.className).not.toMatch(/absolute/);
    for (const name of [/修正前後比較スライダー/]) expect(screen.getByRole('slider', { name })).toBeTruthy();
    for (const name of ['修正前', '修正後', 'フルスクリーン拡大']) expect(screen.getByRole('button', { name })).toBeTruthy();
    for (const el of surface.querySelectorAll('*')) expect(String(el.getAttribute('class'))).not.toMatch(/backdrop-/);
  });

  it('修正前 / 修正後 show one side, and tapping again goes back to the split view', () => {
    render(<TinderCard card={compareCard} isTop onLike={() => {}} onReject={() => {}} onDefer={() => {}} />);
    const slider = screen.getByRole('slider', { name: /比較/ }) as HTMLInputElement;
    fireEvent.click(screen.getByRole('button', { name: '修正前' }));
    expect(slider.value).toBe('100');
    fireEvent.click(screen.getByRole('button', { name: '修正後' }));
    expect(slider.value).toBe('0');
    fireEvent.click(screen.getByRole('button', { name: '修正後' }));
    expect(slider.value).toBe('50');
  });
});
