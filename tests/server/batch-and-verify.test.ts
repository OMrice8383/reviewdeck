import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../../src/server/db.js';
import { createMediaStore } from '../../src/server/mediaStore.js';
import { createCardService } from '../../src/server/cardService.js';
import { createReviewService } from '../../src/server/reviewService.js';
import { createBatchService } from '../../src/server/batchService.js';

describe('batchService', () => {
  it('triggers ready check on all-approved by default, skips with only_rejected, and claims FIFO without double-claim (Review Focus #3)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-b1-'));
    const db = openDatabase(dir);
    const media = createMediaStore(dir, db);
    const cards = createCardService(db, media);
    const reviews = createReviewService(db, media);
    const batches = createBatchService(db);

    const m = media.save(Buffer.from('img'), 'image/png');
    const img = [{ kind: 'image' as const, media_hash: m.hash, mime_type: 'image/png' }];
    const [c1] = cards.createCards([
      { project: 'p', item_key: 'k1', revision: 'r1', title: 'T1', meta: { pr_number: 1, assignee: 'pm' }, media: img },
    ]).cards;
    reviews.stageReview(c1.id, { decision: 'approved', use_as_reference: true, comment: 'これをお手本に' });
    reviews.publishScope({ project: 'p', scope_key: 'pr:1' });

    expect(batches.listReady({ project: 'p' }).length).toBe(1);
    expect(batches.listReady({ project: 'p', only_rejected: true }).length).toBe(0);

    const claimed = batches.claimBatches({ project: 'p', claimed_by: 'pi-1' });
    expect(claimed && !('batches' in claimed)).toBe(true);
    if (claimed && !('batches' in claimed)) {
      expect(claimed.approved_items[0].use_as_reference).toBe(true);
      expect(claimed.approved_items[0].comment).toBe('これをお手本に');
      expect(batches.claimBatches({ project: 'p', claimed_by: 'pi-2' })).toBeNull();
      batches.ackBatch(claimed.batch_id);
      expect(batches.getStatus().claimed).toBe(0);
    }
    db.close();
  });

  it('surfaces stale claims without auto-releasing and supports manual release', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-stale-'));
    const db = openDatabase(dir);
    const media = createMediaStore(dir, db);
    const cards = createCardService(db, media);
    const reviews = createReviewService(db, media);
    const batches = createBatchService(db);

    const m = media.save(Buffer.from('img'), 'image/png');
    const img = [{ kind: 'image' as const, media_hash: m.hash, mime_type: 'image/png' }];
    const [c1] = cards.createCards([{ project: 'p', item_key: 'k1', revision: 'r1', title: 'T1', media: img }]).cards;
    reviews.stageReview(c1.id, { decision: 'rejected', reason_codes: ['copy'] });
    const { batches: [b] } = reviews.publishScope({ project: 'p' });
    batches.claimBatches({ project: 'p', claimed_by: 'pi-1' });
    db.prepare(`UPDATE batches SET claimed_at = '2020-01-01T00:00:00Z' WHERE id = ?`).run(b.id);

    expect(batches.listReady({ project: 'p' }).length).toBe(0);
    expect(batches.getStatus({ staleMinutes: 60 }).stale_claims.map((x) => x.id)).toEqual([b.id]);

    batches.releaseBatch(b.id);
    expect(batches.listReady({ project: 'p' }).length).toBe(1);
    db.close();
  });

  it('reports remaining_unreviewed on deferred cards and enforces strict-revision verify gate (Review Focus #5)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-ver-'));
    const db = openDatabase(dir);
    const media = createMediaStore(dir, db);
    const cards = createCardService(db, media);
    const reviews = createReviewService(db, media);
    const batches = createBatchService(db);

    const m = media.save(Buffer.from('img'), 'image/png');
    const img = [{ kind: 'image' as const, media_hash: m.hash, mime_type: 'image/png' }];
    const [c1, c2] = cards.createCards([
      { project: 'p', item_key: 'a', revision: 'sha1', title: 'A', meta: { pr_number: 42 }, media: img },
      { project: 'p', item_key: 'b', revision: 'sha1', title: 'B', meta: { pr_number: 42 }, media: img },
    ]).cards;
    reviews.stageReview(c1.id, { decision: 'approved' });
    reviews.deferCard(c2.id);
    reviews.publishScope({ project: 'p', scope_key: 'pr:42' });

    const exp = batches.exportBatches({ project: 'p', scope_key: 'pr:42' })[0];
    expect(exp.summary.remaining_unreviewed).toBe(1);
    expect(batches.verifyScope({ project: 'p', scope_key: 'pr:42', revision: 'sha1' }).passed).toBe(false);

    const [b2] = cards.createCards([
      { project: 'p', item_key: 'b', revision: 'sha2', title: 'B', meta: { pr_number: 42 }, media: img },
    ]).cards;
    reviews.stageReview(b2.id, { decision: 'approved' });
    reviews.publishScope({ project: 'p', scope_key: 'pr:42' });

    const relaxed = batches.verifyScope({ project: 'p', scope_key: 'pr:42', revision: 'sha2' });
    expect(relaxed.passed).toBe(true);
    expect(relaxed.approved_at_target_revision).toBe(1);
    expect(relaxed.approved_on_prior_revision).toEqual([{ item_key: 'a', revision: 'sha1' }]);

    const strict = batches.verifyScope({ project: 'p', scope_key: 'pr:42', revision: 'sha2', strict_revision: true });
    expect(strict.passed).toBe(false);
    db.close();
  });

  it('does not pass verifyScope on unconfirmed staged reviews and requires revision when strict_revision is true (Important #5)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-ver-staged-'));
    const db = openDatabase(dir);
    const media = createMediaStore(dir, db);
    const cards = createCardService(db, media);
    const reviews = createReviewService(db, media);
    const batches = createBatchService(db);

    const m = media.save(Buffer.from('img'), 'image/png');
    const img = [{ kind: 'image' as const, media_hash: m.hash, mime_type: 'image/png' }];
    const [c1] = cards.createCards([{ project: 'p', item_key: 'a', revision: 'sha1', title: 'A', media: img }]).cards;
    reviews.stageReview(c1.id, { decision: 'approved' });

    // Staged (not published) must NOT pass verifyScope
    const beforePub = batches.verifyScope({ project: 'p', scope_key: 'default', revision: 'sha1' });
    expect(beforePub.passed).toBe(false);
    expect(beforePub.unapproved_items.length).toBe(1);

    // strict_revision without revision must throw BatchError(400)
    expect(() => batches.verifyScope({ project: 'p', scope_key: 'default', strict_revision: true })).toThrow();

    reviews.publishScope({ project: 'p', scope_key: 'default' });
    expect(batches.verifyScope({ project: 'p', scope_key: 'default', revision: 'sha1', strict_revision: true }).passed).toBe(true);
    db.close();
  });
});
