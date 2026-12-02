import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../../src/server/db.js';
import { createMediaStore } from '../../src/server/mediaStore.js';
import { createCardService, CardValidationError } from '../../src/server/cardService.js';

describe('cardService', () => {
  it('derives scope_key, is idempotent on same revision, and supersedes with media purge on new revision', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-card-'));
    const db = openDatabase(dir);
    const media = createMediaStore(dir, db);
    const cards = createCardService(db, media);
    const m1 = media.save(Buffer.from('v1-img'), 'image/png');
    const m2 = media.save(Buffer.from('v2-img'), 'image/png');

    const first = cards.createCards([{
      project: 'deep-os', item_key: 'login-btn', revision: 'aaa1111',
      title: 'ログインボタンの余白調整', meta: { pr_number: 42 },
      media: [{ kind: 'image', media_hash: m1.hash, mime_type: 'image/png' }],
    }]);
    expect(first.cards[0].scope_key).toBe('pr:42');
    expect(first.cards[0].version_num).toBe(1);

    const retry = cards.createCards([{
      project: 'deep-os', item_key: 'login-btn', revision: 'aaa1111',
      title: 'ログインボタンの余白調整', meta: { pr_number: 42 },
      media: [{ kind: 'image', media_hash: m1.hash, mime_type: 'image/png' }],
    }]);
    expect(retry.cards[0].id).toBe(first.cards[0].id);

    const v2 = cards.createCards([{
      project: 'deep-os', item_key: 'login-btn', revision: 'bbb2222',
      title: 'ログインボタンの余白調整', meta: { pr_number: 42 },
      media: [{ kind: 'image', media_hash: m2.hash, mime_type: 'image/png' }],
    }]);
    expect(v2.cards[0].version_num).toBe(2);
    expect(v2.cards[0].supersedes_card_id).toBe(first.cards[0].id);
    expect(cards.getCard(first.cards[0].id)?.status).toBe('superseded');
    expect(media.resolveFile(m1.hash)).toBeNull();
    expect(media.resolveFile(m2.hash)).not.toBeNull();
    db.close();
  });

  it('rejects javascript:/data: preview_url (Review Focus #4) and emits plain-Japanese warnings', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-url-'));
    const db = openDatabase(dir);
    const media = createMediaStore(dir, db);
    const cards = createCardService(db, media);

    expect(() => cards.createCards([{
      project: 'p', item_key: 'x', revision: 'r1', title: 'テスト',
      preview_url: 'javascript:alert(1)',
    }])).toThrow(CardValidationError);

    const m = media.save(Buffer.from('img'), 'image/png');
    const res = cards.createCards([{
      project: 'p', item_key: 'y', revision: 'r1', title: 'HeaderNav.tsx の z-index 修正',
      preview_url: 'http://dev-server:3000/login',
      media: [{ kind: 'image', media_hash: m.hash, mime_type: 'image/png' }],
    }]);
    expect(res.warnings.length).toBe(1);
    db.close();
  });

  it('cancels unclaimed staged/ready reviews on superseded card and cancels emptied batch', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-cancel-'));
    const db = openDatabase(dir);
    const media = createMediaStore(dir, db);
    const cards = createCardService(db, media);
    const m = media.save(Buffer.from('img'), 'image/png');
    const img = [{ kind: 'image' as const, media_hash: m.hash, mime_type: 'image/png' }];

    const v1 = cards.createCards([{ project: 'p', item_key: 'k', revision: 'r1', title: '確認', media: img }]).cards[0];
    db.prepare(`INSERT INTO batches (id, project, scope_key, assignee, status, approved_count, rejected_count, created_at) VALUES ('b1','p','default','','ready',0,1,'2026-11-30T00:00:00Z')`).run();
    db.prepare(`INSERT INTO reviews (id, card_id, card_revision, decision, reason_codes_json, use_as_reference, severity, comment, conclusion, publish_state, batch_id, reviewed_at) VALUES ('rev1',?,'r1','rejected','["layout"]',0,'must_fix','崩れてる','レイアウト崩れ: 崩れてる','ready','b1','2026-11-30T00:00:00Z')`).run(v1.id);
    db.prepare(`UPDATE cards SET status = 'rejected' WHERE id = ?`).run(v1.id);

    const v2 = cards.createCards([{ project: 'p', item_key: 'k', revision: 'r2', title: '確認', media: img }]).cards[0];
    const rev = db.prepare(`SELECT publish_state FROM reviews WHERE id = 'rev1'`).get() as { publish_state: string };
    const batch = db.prepare(`SELECT status FROM batches WHERE id = 'b1'`).get() as { status: string };
    expect(rev.publish_state).toBe('cancelled');
    expect(batch.status).toBe('cancelled');
    expect(v2.previous_conclusion).toContain('崩れてる');
    db.close();
  });

  it('recomputes batch approved_count/rejected_count when superseding 1 card in a multi-card ready batch (Important #4)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-recount-'));
    const db = openDatabase(dir);
    const media = createMediaStore(dir, db);
    const cards = createCardService(db, media);
    const m = media.save(Buffer.from('img'), 'image/png');
    const img = [{ kind: 'image' as const, media_hash: m.hash, mime_type: 'image/png' }];

    const [c1, c2] = cards.createCards([
      { project: 'p', item_key: 'ok-item', revision: 'r1', title: 'OK項目', media: img },
      { project: 'p', item_key: 'ng-item', revision: 'r1', title: 'NG項目', media: img },
    ]).cards;
    db.prepare(`INSERT INTO batches (id, project, scope_key, assignee, status, approved_count, rejected_count, created_at) VALUES ('b2','p','default','','ready',1,1,'2026-11-30T00:00:00Z')`).run();
    db.prepare(`INSERT INTO reviews (id, card_id, card_revision, decision, reason_codes_json, use_as_reference, severity, comment, conclusion, publish_state, batch_id, reviewed_at) VALUES ('r-ok',?,'r1','approved','[]',0,'must_fix','','LIKE','ready','b2','2026-11-30T00:00:00Z')`).run(c1.id);
    db.prepare(`INSERT INTO reviews (id, card_id, card_revision, decision, reason_codes_json, use_as_reference, severity, comment, conclusion, publish_state, batch_id, reviewed_at) VALUES ('r-ng',?,'r1','rejected','["layout"]',0,'must_fix','ずれ','レイアウト崩れ','ready','b2','2026-11-30T00:00:00Z')`).run(c2.id);

    cards.createCards([{ project: 'p', item_key: 'ng-item', revision: 'r2', title: 'NG項目', media: img }]);
    const batch = db.prepare(`SELECT status, approved_count, rejected_count FROM batches WHERE id = 'b2'`).get() as {
      status: string; approved_count: number; rejected_count: number;
    };
    expect(batch).toEqual({ status: 'ready', approved_count: 1, rejected_count: 0 });
    db.close();
  });

  it('rejects visual cards without media and allows text-only human-decision cards only with plain_summary', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-media-guard-'));
    const db = openDatabase(dir);
    const media = createMediaStore(dir, db);
    const cards = createCardService(db, media);

    expect(() => cards.createCards([{
      project: 'p', item_key: 'no-img', revision: 'r1', title: '画像なしカード',
      meta: { assignee: 'auto' },
    }])).toThrow(CardValidationError);

    expect(() => cards.createCards([{
      project: 'p', item_key: 'no-summary', revision: 'r1', title: '判断カード',
      meta: { assignee: 'human-decision' },
    }])).toThrow(CardValidationError);

    const ok = cards.createCards([{
      project: 'p', item_key: 'ok-decision', revision: 'r1', title: '資料の配置をお願いします',
      plain_summary: 'テスト用ログイン資料が見つかりません。A: 資料を置く / B: 作り直す、どちらか選んでください。',
      meta: { assignee: 'human-decision', issue_number: 412 },
    }]);
    expect(ok.cards).toHaveLength(1);
    expect(ok.cards[0].scope_key).toBe('issue:412');
    db.close();
  });

  it('rejects javascript: in meta.pr_url and meta.issue_url (Important #7)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-metaurl-'));
    const db = openDatabase(dir);
    const media = createMediaStore(dir, db);
    const cards = createCardService(db, media);

    expect(() => cards.createCards([{
      project: 'p', item_key: 'k1', revision: 'r1', title: 'テスト',
      meta: { pr_url: 'javascript:alert(1)' },
    }])).toThrow(CardValidationError);

    expect(() => cards.createCards([{
      project: 'p', item_key: 'k2', revision: 'r1', title: 'テスト',
      meta: { issue_url: 'data:text/html,<script>' },
    }])).toThrow(CardValidationError);
    db.close();
  });
});
