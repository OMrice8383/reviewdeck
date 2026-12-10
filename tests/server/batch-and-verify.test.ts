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
  it('keeps a superseded source cancelled while its separately claimed clarification is handled', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-cancelled-source-'));
    const db = openDatabase(dir);
    try {
      const media = createMediaStore(dir, db);
      const cards = createCardService(db, media);
      const reviews = createReviewService(db, media);
      const batches = createBatchService(db);
      const input = { project: 'p', scope_key: 'pr:1', item_key: 'screen', title: '確認', revision: 'v1',
        plain_summary: '配置を確認してください', meta: { assignee: 'human-decision' } };
      const [original] = cards.createCards([input]).cards;
      reviews.stageReview(original.id, { decision: 'rejected', comment: '配置を変更' });
      const { batches: [source] } = reviews.publishScope();
      const key = `clarify:${source.id}`;
      const [question] = cards.createCards([{ ...input, item_key: key, scope_key: key,
        meta: { ...input.meta, kind: 'reviewdeck_clarification', source_batch_id: source.id } }]).cards;
      reviews.stageReview(question.id, { decision: 'approved', comment: '右へ' });
      const { batches: [answer] } = reviews.publishScope();
      expect(batches.claimBatches({ batch_id: answer.id })).toMatchObject({ status: 'claimed' });
      const [revision] = cards.createCards([{ ...input, revision: 'v2',
        meta: { ...input.meta, reply_to_card_id: question.id } }]).cards;
      const inspect = (id: string) => batches.exportBatches({ batch_id: id })[0];
      const verify = () => batches.verifyScope({ project: 'p', scope_key: 'pr:1', revision: 'v2', strict_revision: true });
      expect(inspect(source.id)).toMatchObject({ status: 'cancelled', cancelled_card_ids: [original.id] });
      expect(() => batches.ackBatch(source.id)).toThrow('Cannot ack a cancelled batch');
      expect(verify().passed).toBe(false);
      reviews.stageReview(revision.id, { decision: 'approved' });
      expect(verify().passed).toBe(false);
      expect(inspect(answer.id).status).toBe('claimed');
      const { batches: [approval] } = reviews.publishScope();
      expect(verify()).toMatchObject({ passed: true, approved_at_target_revision: 1 });
      expect(batches.ackBatch(answer.id).status).toBe('acked');
      expect(inspect(source.id).status).toBe('cancelled');
      expect(inspect(approval.id).status).toBe('ready');
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('adopts an in-flight legacy answer without issuing a second question or dispatching two workers', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-legacy-wait-'));
    const db = openDatabase(dir);
    try {
      const media = createMediaStore(dir, db);
      const cards = createCardService(db, media);
      const reviews = createReviewService(db, media);
      const batches = createBatchService(db);
      const input = { project: 'p', title: '確認', revision: 'rev', plain_summary: 'どちらにしますか？', meta: { assignee: 'human-decision' } };
      const [sourceCard] = cards.createCards([{ ...input, item_key: 'source' }]).cards;
      reviews.stageReview(sourceCard.id, { decision: 'approved' });
      const { batches: [source] } = reviews.publishScope();
      const key = `clarify:${source.id}`;
      const [legacyCard] = cards.createCards([{ ...input, item_key: key, scope_key: key,
        meta: { ...input.meta, source_batch_id: source.id, kind: 'reviewdeck_clarification' } }]).cards;
      reviews.stageReview(legacyCard.id, { decision: 'rejected', comment: 'タブを残す' });
      const { batches: [answer] } = reviews.publishScope();
      batches.claimBatches({ batch_id: answer.id });
      batches.claimBatches({ batch_id: source.id });
      batches.releaseBatch(source.id, {question: input.plain_summary});
      expect(batches.claimBatches({all: true})).toBeNull();
      expect(db.prepare('SELECT count(*) AS n FROM cards').get()?.n).toBe(2);
      // The owner gives up the legacy claim. Only the original batch is now actionable.
      batches.releaseBatch(answer.id);
      expect(batches.listReady().map((b) => b.id)).toEqual([source.id]);
      expect(batches.claimBatches({batch_id: source.id})).toMatchObject({
        clarification_answer: {question: input.plain_summary, decision: 'rejected', comment: 'タブを残す'},
      });
    } finally {
      db.close();
      fs.rmSync(dir, {recursive: true, force: true});
    }
  });

  it('parks ready batches across restarts, counts only ordinary releases and resumes on published answers', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-wait-'));
    let db = openDatabase(dir);
    try {
      const media = createMediaStore(dir, db);
      const cards = createCardService(db, media);
      const reviews = createReviewService(db, media);
      const [source] = cards.createCards([{ project: 'p', item_key: 'first', title: 'First', revision: 'rev',
        plain_summary: '内容を確認してください', meta: { assignee: 'human-decision' } }]).cards;
      reviews.stageReview(source.id, { decision: 'approved' });
      const { batches: [batch] } = reviews.publishScope();
      let service = createBatchService(db);
      const filter = { batch_id: batch.id };
      expect(service.claimBatches({ batch_id: 'nonexistent' })).toBeNull();
      service.claimBatches(filter);
      expect(() => service.releaseBatch(batch.id, { issue: 'bad' })).toThrow();
      expect(service.releaseBatch(batch.id).retry_count).toBe(1);
      service.claimBatches(filter);
      service.releaseBatch(batch.id, { issue: 'Org/Repo#4' });
      expect(() => service.resumeIssue(batch.id, 'org/repo#5')).toThrow();
      db.close();
      db = openDatabase(dir);
      service = createBatchService(db);
      expect(service.listWaiting()[0].wait_for).toEqual({ issue: 'org/repo#4' });
      expect(service.claimBatches(filter)).toBeNull();
      expect(service.claimBatches({all: true})).toBeNull();
      expect(service.exportBatches({status: 'ready'})).toEqual([]);
      expect(service.listReady()).toEqual([]);
      expect(service.resumeIssue(batch.id, 'org/repo#4').retry_count).toBe(0);
      service.claimBatches(filter);
      expect(service.releaseBatch(batch.id).retry_count).toBe(1);
      service.claimBatches(filter);
      const question = { question: 'この案でよいですか？' };
      expect(service.releaseBatch(batch.id, question).retry_count).toBe(1);
      service.releaseBatch(batch.id, question);
      const pending = db.prepare("SELECT id FROM cards WHERE status = 'pending'").all();
      expect(pending).toHaveLength(1);
      const reviewer = createReviewService(db, createMediaStore(dir, db));
      reviewer.stageReview(String(pending[0].id), { decision: 'rejected', comment: '別案で' });
      expect(service.claimBatches(filter)).toBeNull();
      reviewer.publishScope();
      expect(service.listReady().map((b) => b.id)).toEqual([batch.id]);
      expect(service.claimBatches(filter)).toMatchObject({
        retry_count: 0, clarification_answer: { question: question.question, decision: 'rejected', comment: '別案で' },
      });
    } finally {
      db.close();
      fs.rmSync(dir, {recursive: true, force: true});
    }
  });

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

  it('keeps a plain LIKE comment (a fix request) in every export the AI reads', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-likecomment-'));
    const db = openDatabase(dir);
    const media = createMediaStore(dir, db);
    const cards = createCardService(db, media);
    const reviews = createReviewService(db, media);
    const batches = createBatchService(db);
    const m = media.save(Buffer.from('img'), 'image/png');
    const img = [{ kind: 'image' as const, media_hash: m.hash, mime_type: 'image/png' }];
    const [c1, c2] = cards.createCards([
      { project: 'p', item_key: 'k1', revision: 'r1', title: 'T1', meta: { pr_number: 3, assignee: 'pm' }, media: img },
      { project: 'p', item_key: 'k2', revision: 'r1', title: 'T2', meta: { pr_number: 3, assignee: 'pm' }, media: img },
    ]).cards;
    reviews.stageReview(c1.id, { decision: 'approved', comment: 'ここの余白だけ直して' });
    reviews.stageReview(c2.id, { decision: 'approved' });
    const want = [{ item_key: 'k1', version_num: 1, revision: 'r1', comment: 'ここの余白だけ直して' }, { item_key: 'k2', version_num: 1, revision: 'r1' }];

    expect(batches.exportBatches({ project: 'p', include_staged: true }).map((b) => b.approved_items)).toEqual([want]);
    reviews.publishScope({ project: 'p', scope_key: 'pr:3' });
    expect(batches.exportBatches({ project: 'p' }).map((b) => b.approved_items)).toEqual([want]);
    const claimed = batches.claimBatches({ project: 'p', assignee: 'pm' });
    expect(claimed && !('batches' in claimed) && claimed.approved_items).toEqual(want);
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
