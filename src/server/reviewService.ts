import type { DatabaseSync } from 'node:sqlite';
import { ulid } from 'ulid';
import { withTransaction } from './db.js';
import type { MediaStore } from './mediaStore.js';
import {
  REASON_LABEL_MAP,
  type BatchRecord,
  type CardMeta,
  type CardStatus,
  type ReviewInput,
  type ReviewRecord,
} from '../shared/types.js';

export class ReviewError extends Error {
  readonly statusCode: 400 | 404 | 409;

  constructor(message: string, statusCode: 400 | 404 | 409) {
    super(message);
    this.name = 'ReviewError';
    this.statusCode = statusCode;
  }
}

export function buildConclusion(input: {
  decision: 'approved' | 'rejected';
  reason_codes: string[];
  use_as_reference: boolean;
  comment: string;
}): string {
  const comment = input.comment.trim();
  if (input.decision === 'approved') {
    const parts: string[] = [];
    if (input.use_as_reference) parts.push('★お手本');
    if (comment) parts.push(comment);
    const text = parts.length > 0 ? `LIKE (${parts.join(' / ')})` : 'LIKE';
    return text.slice(0, 140);
  }
  const labels = input.reason_codes.map((c) => REASON_LABEL_MAP[c] ?? c);
  const head = labels.length > 0 ? labels.join('・') : '差し戻し';
  const text = comment ? `${head}: ${comment}` : head;
  return text.slice(0, 140);
}

export interface ReviewService {
  stageReview(cardId: string, input: ReviewInput): ReviewRecord;
  deferCard(cardId: string): { id: string; status: 'deferred' };
  undoReview(cardId: string): { id: string; status: 'pending' };
  publishScope(filter?: {
    project?: string;
    scope_key?: string;
  }): { batches: BatchRecord[]; purged_media_count: number };
}

export function createReviewService(db: DatabaseSync, mediaStore: MediaStore): ReviewService {
  return {
    stageReview(cardId: string, input: ReviewInput): ReviewRecord {
      if (input.decision !== 'approved' && input.decision !== 'rejected') {
        throw new ReviewError('decision must be approved or rejected', 400);
      }

      return withTransaction(db, () => {
        const card = db
          .prepare(`SELECT id, revision, status FROM cards WHERE id = ?`)
          .get(cardId) as { id: string; revision: string; status: CardStatus } | undefined;

        if (!card) throw new ReviewError(`Card not found: ${cardId}`, 404);
        if (card.status === 'superseded') {
          throw new ReviewError('Cannot review a superseded card', 409);
        }

        // Check if already published/claimed/acked
        const published = db
          .prepare(
            `SELECT id FROM reviews WHERE card_id = ? AND publish_state IN ('ready','claimed','acked') LIMIT 1`,
          )
          .get(cardId);
        if (published) {
          throw new ReviewError('Card review has already been published', 409);
        }

        // Replace any existing staged review
        db.prepare(`DELETE FROM reviews WHERE card_id = ? AND publish_state = 'staged'`).run(cardId);

        const reasonCodes =
          input.decision === 'rejected'
            ? [...new Set((input.reason_codes ?? []).map((c) => c.trim()).filter(Boolean))]
            : [];
        const useAsReference = input.decision === 'approved' && Boolean(input.use_as_reference);
        const severity = input.severity === 'minor' ? 'minor' : 'must_fix';
        const comment = (input.comment ?? '').trim();
        const conclusion = buildConclusion({
          decision: input.decision,
          reason_codes: reasonCodes,
          use_as_reference: useAsReference,
          comment,
        });

        const id = ulid();
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO reviews (id, card_id, card_revision, decision, reason_codes_json, use_as_reference, severity, comment, conclusion, publish_state, batch_id, reviewed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'staged', NULL, ?)`,
        ).run(
          id,
          card.id,
          card.revision,
          input.decision,
          JSON.stringify(reasonCodes),
          useAsReference ? 1 : 0,
          severity,
          comment,
          conclusion,
          now,
        );

        db.prepare(`UPDATE cards SET status = ? WHERE id = ?`).run(input.decision, card.id);

        return {
          id,
          card_id: card.id,
          card_revision: card.revision,
          decision: input.decision,
          reason_codes: reasonCodes,
          use_as_reference: useAsReference,
          severity,
          comment,
          conclusion,
          publish_state: 'staged',
          reviewed_at: now,
        };
      }, true);
    },

    deferCard(cardId: string): { id: string; status: 'deferred' } {
      return withTransaction(db, () => {
        const card = db
          .prepare(`SELECT id, status FROM cards WHERE id = ?`)
          .get(cardId) as { id: string; status: CardStatus } | undefined;
        if (!card) throw new ReviewError(`Card not found: ${cardId}`, 404);
        if (card.status === 'superseded') {
          throw new ReviewError('Cannot defer a superseded card', 409);
        }
        const published = db
          .prepare(
            `SELECT id FROM reviews WHERE card_id = ? AND publish_state IN ('ready','claimed','acked') LIMIT 1`,
          )
          .get(cardId);
        if (published) {
          throw new ReviewError('Cannot defer a card whose review is already published', 409);
        }

        db.prepare(`DELETE FROM reviews WHERE card_id = ? AND publish_state = 'staged'`).run(cardId);
        db.prepare(`UPDATE cards SET status = 'deferred' WHERE id = ?`).run(cardId);
        return { id: cardId, status: 'deferred' };
      }, true);
    },

    undoReview(cardId: string): { id: string; status: 'pending' } {
      return withTransaction(db, () => {
        const staged = db
          .prepare(`SELECT id FROM reviews WHERE card_id = ? AND publish_state = 'staged' LIMIT 1`)
          .get(cardId) as { id: string } | undefined;

        if (!staged) {
          throw new ReviewError('No undoable staged review found for this card', 409);
        }

        db.prepare(`DELETE FROM reviews WHERE id = ?`).run(staged.id);
        db.prepare(`UPDATE cards SET status = 'pending' WHERE id = ?`).run(cardId);
        return { id: cardId, status: 'pending' };
      }, true);
    },

    publishScope(filter: { project?: string; scope_key?: string } = {}) {
      const clauses = [`r.publish_state = 'staged'`, `c.status != 'superseded'`];
      const params: string[] = [];
      if (filter.project) {
        clauses.push(`c.project = ?`);
        params.push(filter.project);
      }
      if (filter.scope_key) {
        clauses.push(`c.scope_key = ?`);
        params.push(filter.scope_key);
      }

      const purgeCandidates: string[] = [];
      const createdBatches: BatchRecord[] = [];

      withTransaction(db, () => {
        const rows = db
          .prepare(
            `SELECT r.id AS review_id, r.card_id, r.decision, r.comment, c.project, c.scope_key, c.meta_json
             FROM reviews r
             JOIN cards c ON c.id = r.card_id
             WHERE ${clauses.join(' AND ')}
             ORDER BY r.reviewed_at ASC`,
          )
          .all(...params) as Array<{
            review_id: string;
            card_id: string;
            decision: 'approved' | 'rejected';
            comment: string;
            project: string;
            scope_key: string;
            meta_json: string;
          }>;

        if (rows.length === 0) return;

        // Partition by (project, scope_key, assignee)
        const groups = new Map<
          string,
          { project: string; scope_key: string; assignee: string; items: typeof rows }
        >();

        for (const row of rows) {
          const meta = JSON.parse(row.meta_json) as CardMeta;
          if (meta.kind === 'reviewdeck_clarification' || meta.kind === 'reviewdeck_wait_question') {
            const source = db.prepare(`UPDATE batches SET clarification_answer = json_object('question', json_extract(wait_for, '$.question'), 'decision', ?, 'comment', ?),
              wait_for = NULL, retry_count = 0, question_card_id = NULL WHERE status = 'ready' AND question_card_id = ? RETURNING id`)
              .get(row.decision, row.comment, row.card_id);
            if (source || meta.kind === 'reviewdeck_wait_question') {
              db.prepare("UPDATE reviews SET publish_state = 'acked' WHERE id = ?").run(row.review_id);
              continue;
            }
          }
          const assignee = (meta.assignee ?? '').trim();
          const key = `${row.project}\0${row.scope_key}\0${assignee}`;
          let g = groups.get(key);
          if (!g) {
            g = { project: row.project, scope_key: row.scope_key, assignee, items: [] };
            groups.set(key, g);
          }
          g.items.push(row);
        }

        const now = new Date().toISOString();
        for (const group of groups.values()) {
          const batchId = ulid();
          let approvedCount = 0;
          let rejectedCount = 0;
          for (const item of group.items) {
            if (item.decision === 'approved') approvedCount++;
            else rejectedCount++;
          }

          db.prepare(
            `INSERT INTO batches (id, project, scope_key, assignee, status, approved_count, rejected_count, created_at)
             VALUES (?, ?, ?, ?, 'ready', ?, ?, ?)`,
          ).run(
            batchId,
            group.project,
            group.scope_key,
            group.assignee,
            approvedCount,
            rejectedCount,
            now,
          );

          for (const item of group.items) {
            db.prepare(
              `UPDATE reviews SET publish_state = 'ready', batch_id = ? WHERE id = ?`,
            ).run(batchId, item.review_id);

            purgeCandidates.push(...mediaStore.detachCardMedia(item.card_id));
          }

          createdBatches.push({
            id: batchId,
            project: group.project,
            scope_key: group.scope_key,
            assignee: group.assignee,
            status: 'ready',
            approved_count: approvedCount,
            rejected_count: rejectedCount,
            created_at: now,
          });
        }
      }, true);

      const purgedMediaCount =
        purgeCandidates.length > 0 ? mediaStore.purgeUnreferenced(purgeCandidates) : 0;

      return { batches: createdBatches, purged_media_count: purgedMediaCount };
    },
  };
}
