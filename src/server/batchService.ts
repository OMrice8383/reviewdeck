import type { DatabaseSync } from 'node:sqlite';
import { ulid } from 'ulid';
import { withTransaction } from './db.js';
import {
  SCHEMA_VERSION,
  type BatchExportApprovedItem,
  type BatchExportPayload,
  type BatchExportRejectedItem,
  type BatchRecord,
  type BatchWait,
  type BatchStatus,
  type CardMeta,
  type CardStatus,
  type ReviewSeverity,
  type VerifyResult,
} from '../shared/types.js';

export class BatchError extends Error {
  readonly statusCode: 400 | 404 | 409;

  constructor(message: string, statusCode: 400 | 404 | 409) {
    super(message);
    this.name = 'BatchError';
    this.statusCode = statusCode;
  }
}

interface BatchRow {
  wait_for: string | null;
  retry_count: number;
  clarification_answer: string | null;
  id: string;
  project: string;
  scope_key: string;
  assignee: string;
  status: BatchStatus;
  approved_count: number;
  rejected_count: number;
  claimed_by: string | null;
  claimed_at: string | null;
  created_at: string;
}

interface JoinedReviewRow {
  card_id: string;
  item_key: string;
  version_num: number;
  card_revision: string;
  title: string;
  meta_json: string;
  decision: 'approved' | 'rejected';
  reason_codes_json: string;
  use_as_reference: number;
  severity: ReviewSeverity;
  comment: string;
}

function mapBatch(row: BatchRow): BatchRecord {
  return {
    retry_count: row.retry_count,
    ...(row.wait_for ? { wait_for: JSON.parse(row.wait_for) } : {}),
    id: row.id,
    project: row.project,
    scope_key: row.scope_key,
    assignee: row.assignee,
    status: row.status,
    approved_count: row.approved_count,
    rejected_count: row.rejected_count,
    claimed_by: row.claimed_by ?? undefined,
    claimed_at: row.claimed_at ?? undefined,
    created_at: row.created_at,
  };
}

export interface BatchFilter {
  batch_id?: string;
  project?: string;
  scope_key?: string;
  pr?: number;
  assignee?: string;
  only_rejected?: boolean;
}

export interface ClaimOptions extends BatchFilter {
  all?: boolean;
  claimed_by?: string;
}

export interface ExportOptions extends BatchFilter {
  batch_id?: string;
  include_staged?: boolean;
  status?: BatchStatus | 'all';
}

export interface BatchService {
  listReady(filter?: BatchFilter): BatchRecord[];
  listBatches(filter?: BatchFilter & { status?: BatchStatus | 'stale' | 'all'; staleMinutes?: number }): BatchRecord[];
  claimBatches(opts?: ClaimOptions): BatchExportPayload | { batches: BatchExportPayload[] } | null;
  exportBatches(opts?: ExportOptions): BatchExportPayload[];
  ackBatch(batchId: string): BatchRecord;
  releaseBatch(batchId: string, wait?: unknown): BatchRecord;
  listWaiting(): BatchRecord[];
  resumeIssue(batchId: string, issue: unknown): BatchRecord;
  getStatus(opts?: { staleMinutes?: number }): {
    ready: number;
    claimed: number;
    stale_claims: BatchRecord[];
  };
  verifyScope(input: {
    project: string;
    scope_key?: string;
    pr?: number;
    revision?: string;
    strict_revision?: boolean;
  }): VerifyResult;
  pruneOldRecords(olderThanDays: number): { deleted_cards: number; deleted_batches: number };
}

const VALID_BATCH_STATUSES = new Set<string>(['ready', 'claimed', 'acked', 'cancelled']);
const PICKABLE = { clause: "status = 'ready' AND wait_for IS NULL" };

function parseWait(input: unknown): BatchWait {
  if (input && typeof input === 'object' && Object.keys(input).length === 1) {
    if ('question' in input && typeof input.question === 'string' && input.question.trim()) {
      return { question: input.question.trim() };
    }
    if ('issue' in input && typeof input.issue === 'string' && /^[\w.-]+\/[\w.-]+#[1-9]\d*$/.test(input.issue)) {
      return { issue: input.issue.toLowerCase() };
    }
  }
  throw new BatchError('wait_for requires a question or owner/repo#issue', 400);
}

function buildWhereFromFilter(
  filter: BatchFilter,
  status?: { clause: string; params?: Array<string | number> },
): { where: string; params: Array<string | number> } {
  const clauses: string[] = [];
  const params: Array<string | number> = [];
  if (status) {
    clauses.push(status.clause);
    if (status.params) params.push(...status.params);
  }
  if (filter.batch_id !== undefined) {
    if (typeof filter.batch_id !== 'string' || !filter.batch_id) throw new BatchError('Invalid batch_id', 400);
    clauses.push('id = ?');
    params.push(filter.batch_id);
  }
  if (filter.project) {
    clauses.push('project = ?');
    params.push(filter.project);
  }
  if (filter.scope_key) {
    clauses.push('scope_key = ?');
    params.push(filter.scope_key);
  } else if (filter.pr !== undefined) {
    clauses.push('scope_key = ?');
    params.push(`pr:${filter.pr}`);
  }
  if (filter.assignee !== undefined) {
    clauses.push('assignee = ?');
    params.push(filter.assignee);
  }
  if (filter.only_rejected) {
    clauses.push('rejected_count > 0');
  }
  return {
    where: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
  };
}

export function createBatchService(db: DatabaseSync, beforeQuestion?: (project: string, meta: CardMeta, question: string) => void): BatchService {
  function finishClarificationHandoff(answerBatch: string) {
    const source = db.prepare(`UPDATE batches AS b SET
      clarification_answer = (SELECT json_object('question', json_extract(b.wait_for, '$.question'), 'decision', r.decision, 'comment', r.comment)
        FROM reviews r WHERE r.batch_id = ? AND r.card_id = b.question_card_id AND r.publish_state != 'cancelled'),
      wait_for = NULL, retry_count = 0, question_card_id = NULL
      WHERE b.status = 'ready' AND b.question_card_id IN (SELECT card_id FROM reviews WHERE batch_id = ? AND publish_state != 'cancelled')
      AND (SELECT COUNT(*) FROM reviews WHERE batch_id = ? AND publish_state != 'cancelled') = 1`)
      .run(answerBatch, answerBatch, answerBatch);
    if (!source.changes) return false;
    db.prepare("UPDATE batches SET status = 'acked' WHERE id = ?").run(answerBatch);
    db.prepare("UPDATE reviews SET publish_state = 'acked' WHERE batch_id = ? AND publish_state != 'cancelled'").run(answerBatch);
    return true;
  }
  function countRemainingUnreviewed(project: string, scopeKey: string): number {
    const row = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM cards WHERE project = ? AND scope_key = ? AND status IN ('pending', 'deferred')`,
      )
      .get(project, scopeKey) as { cnt: number };
    return row.cnt;
  }

  function buildPayload(batch: BatchRow, onlyRejected = false): BatchExportPayload {
    const rows = db
      .prepare(
        `SELECT r.card_id, c.item_key, c.version_num, r.card_revision, c.title, c.meta_json,
                r.decision, r.reason_codes_json, r.use_as_reference, r.severity, r.comment
         FROM reviews r
         JOIN cards c ON c.id = r.card_id
         WHERE r.batch_id = ? AND r.publish_state != 'cancelled'
         ORDER BY r.reviewed_at ASC`,
      )
      .all(batch.id) as unknown as JoinedReviewRow[];

    const meta: CardMeta = {};
    const rejectedItems: BatchExportRejectedItem[] = [];
    const approvedItems: BatchExportApprovedItem[] = [];

    for (const r of rows) {
      const m = JSON.parse(r.meta_json) as CardMeta;
      Object.assign(meta, m);

      if (r.decision === 'rejected') {
        const item: BatchExportRejectedItem = {
          card_id: r.card_id,
          item_key: r.item_key,
          version_num: r.version_num,
          revision: r.card_revision,
          title: r.title,
          severity: r.severity,
          reasons: JSON.parse(r.reason_codes_json) as string[],
        };
        if (r.comment) item.comment = r.comment;
        rejectedItems.push(item);
      } else if (!onlyRejected) {
        const item: BatchExportApprovedItem = {
          item_key: r.item_key,
          version_num: r.version_num,
          revision: r.card_revision,
        };
        if (r.use_as_reference === 1) item.use_as_reference = true;
        if (r.comment) item.comment = r.comment;
        approvedItems.push(item);
      }
    }

    if (batch.assignee) meta.assignee = batch.assignee;

    return {
      schema_version: SCHEMA_VERSION,
      batch_id: batch.id,
      status: batch.status,
      ...(batch.status === 'cancelled' ? {
        cancelled_card_ids: db.prepare("SELECT DISTINCT card_id FROM reviews WHERE batch_id = ? AND publish_state = 'cancelled' ORDER BY card_id")
          .all(batch.id).map((r) => String(r.card_id)),
      } : {}),
      retry_count: batch.retry_count,
      ...(batch.wait_for ? { wait_for: JSON.parse(batch.wait_for) } : {}),
      ...(batch.clarification_answer ? { clarification_answer: JSON.parse(batch.clarification_answer) } : {}),
      project: batch.project,
      scope_key: batch.scope_key,
      meta,
      summary: {
        approved: batch.approved_count,
        rejected: batch.rejected_count,
        remaining_unreviewed: countRemainingUnreviewed(batch.project, batch.scope_key),
      },
      rejected_items: rejectedItems,
      approved_items: approvedItems,
    };
  }

  function buildStagedPayloads(opts: ExportOptions): BatchExportPayload[] {
    const clauses = [`r.publish_state = 'staged'`, `c.status != 'superseded'`];
    const params: string[] = [];
    if (opts.project) {
      clauses.push('c.project = ?');
      params.push(opts.project);
    }
    const scopeKey = opts.scope_key ?? (opts.pr !== undefined ? `pr:${opts.pr}` : undefined);
    if (scopeKey) {
      clauses.push('c.scope_key = ?');
      params.push(scopeKey);
    }

    const rows = db
      .prepare(
        `SELECT r.card_id, c.project, c.scope_key, c.item_key, c.version_num, r.card_revision, c.title, c.meta_json,
                r.decision, r.reason_codes_json, r.use_as_reference, r.severity, r.comment
         FROM reviews r
         JOIN cards c ON c.id = r.card_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY r.reviewed_at ASC`,
      )
      .all(...params) as unknown as Array<JoinedReviewRow & { project: string; scope_key: string }>;

    const groups = new Map<string, Array<JoinedReviewRow & { project: string; scope_key: string }>>();
    for (const r of rows) {
      const m = JSON.parse(r.meta_json) as CardMeta;
      const assignee = (m.assignee ?? '').trim();
      if (opts.assignee !== undefined && assignee !== opts.assignee) continue;
      const key = `${r.project}\0${r.scope_key}\0${assignee}`;
      const list = groups.get(key) ?? [];
      list.push(r);
      groups.set(key, list);
    }

    const results: BatchExportPayload[] = [];
    for (const items of groups.values()) {
      const first = items[0];
      const meta: CardMeta = {};
      const rejectedItems: BatchExportRejectedItem[] = [];
      const approvedItems: BatchExportApprovedItem[] = [];
      let approved = 0;
      let rejected = 0;
      for (const r of items) {
        Object.assign(meta, JSON.parse(r.meta_json) as CardMeta);
        if (r.decision === 'rejected') {
          rejected++;
          const it: BatchExportRejectedItem = {
            card_id: r.card_id,
            item_key: r.item_key,
            version_num: r.version_num,
            revision: r.card_revision,
            title: r.title,
            severity: r.severity,
            reasons: JSON.parse(r.reason_codes_json) as string[],
          };
          if (r.comment) it.comment = r.comment;
          rejectedItems.push(it);
        } else {
          approved++;
          if (!opts.only_rejected) {
            const it: BatchExportApprovedItem = {
              item_key: r.item_key,
              version_num: r.version_num,
              revision: r.card_revision,
            };
            if (r.use_as_reference === 1) it.use_as_reference = true;
            if (r.comment) it.comment = r.comment;
            approvedItems.push(it);
          }
        }
      }
      if (opts.only_rejected && rejected === 0) continue;
      results.push({
        schema_version: SCHEMA_VERSION,
        batch_id: 'staged',
        status: 'staged',
        project: first.project,
        scope_key: first.scope_key,
        meta,
        summary: {
          approved,
          rejected,
          remaining_unreviewed: countRemainingUnreviewed(first.project, first.scope_key),
        },
        rejected_items: rejectedItems,
        approved_items: approvedItems,
      });
    }
    return results;
  }

  return {
    listWaiting() {
      const rows = db.prepare("SELECT * FROM batches WHERE status = 'ready' AND wait_for IS NOT NULL").all() as unknown as BatchRow[];
      return rows.map(mapBatch);
    },

    resumeIssue(batchId, issue) {
      const wait = parseWait({ issue });
      const row = db.prepare(`UPDATE batches SET wait_for = NULL, retry_count = 0 WHERE id = ? AND status = 'ready' AND wait_for = ? RETURNING *`)
        .get(batchId, JSON.stringify(wait)) as unknown as BatchRow | undefined;
      if (!row) throw new BatchError('Batch is not waiting on this issue', 409);
      return mapBatch(row);
    },

    listReady(filter: BatchFilter = {}): BatchRecord[] {
      const { where, params } = buildWhereFromFilter(filter, PICKABLE);
      const rows = db
        .prepare(`SELECT * FROM batches ${where} ORDER BY created_at ASC`)
        .all(...params) as unknown as BatchRow[];
      return rows.map(mapBatch);
    },

    listBatches(filter = {}): BatchRecord[] {
      const staleMinutes = filter.staleMinutes ?? 60;
      if (filter.status === 'stale') {
        const cutoff = new Date(Date.now() - staleMinutes * 60_000).toISOString();
        const { where, params } = buildWhereFromFilter(filter, {
          clause: `status = 'claimed' AND claimed_at <= ?`,
          params: [cutoff],
        });
        const rows = db
          .prepare(`SELECT * FROM batches ${where} ORDER BY claimed_at ASC`)
          .all(...params) as unknown as BatchRow[];
        return rows.map(mapBatch);
      }
      if (filter.status && filter.status !== 'all' && !VALID_BATCH_STATUSES.has(filter.status)) {
        throw new BatchError(`Invalid batch status: ${filter.status}`, 400);
      }
      const status =
        filter.status && filter.status !== 'all'
          ? { clause: 'status = ?', params: [filter.status] }
          : undefined;
      const { where, params } = buildWhereFromFilter(filter, filter.status === 'ready' ? PICKABLE : status);
      const rows = db
        .prepare(`SELECT * FROM batches ${where} ORDER BY created_at DESC`)
        .all(...params) as unknown as BatchRow[];
      return rows.map(mapBatch);
    },

    claimBatches(opts: ClaimOptions = {}) {
      const claimedBy = opts.claimed_by?.trim() || 'agent';
      const now = new Date().toISOString();

      return withTransaction(db, () => {
        const { where, params } = buildWhereFromFilter(opts, PICKABLE);
        const limit = opts.all ? '' : 'LIMIT 1';
        const rows = db
          .prepare(`SELECT * FROM batches ${where} ORDER BY created_at ASC ${limit}`)
          .all(...params) as unknown as BatchRow[];

        if (rows.length === 0) return null;

        const payloads: BatchExportPayload[] = [];
        for (const row of rows) {
          db.prepare(
            `UPDATE batches SET status = 'claimed', claimed_by = ?, claimed_at = ? WHERE id = ?`,
          ).run(claimedBy, now, row.id);
          db.prepare(
            `UPDATE reviews SET publish_state = 'claimed' WHERE batch_id = ? AND publish_state = 'ready'`,
          ).run(row.id);
          payloads.push(buildPayload({ ...row, status: 'claimed' }, Boolean(opts.only_rejected)));
        }

        return opts.all ? { batches: payloads } : payloads[0];
      }, true);
    },

    exportBatches(opts: ExportOptions = {}): BatchExportPayload[] {
      if (opts.batch_id) {
        const row = db
          .prepare(`SELECT * FROM batches WHERE id = ?`)
          .get(opts.batch_id) as unknown as BatchRow | undefined;
        return row ? [buildPayload(row, Boolean(opts.only_rejected))] : [];
      }

      if (opts.status && opts.status !== 'all' && !VALID_BATCH_STATUSES.has(opts.status)) {
        throw new BatchError(`Invalid batch status: ${opts.status}`, 400);
      }
      const status =
        opts.status && opts.status !== 'all'
          ? { clause: 'status = ?', params: [opts.status] }
          : opts.status === 'all'
            ? undefined
            : PICKABLE;

      const { where, params } = buildWhereFromFilter(opts, opts.status === 'ready' ? PICKABLE : status);
      const rows = db
        .prepare(`SELECT * FROM batches ${where} ORDER BY created_at ASC`)
        .all(...params) as unknown as BatchRow[];

      const payloads = rows.map((r) => buildPayload(r, Boolean(opts.only_rejected)));
      if (opts.include_staged) {
        payloads.push(...buildStagedPayloads(opts));
      }
      return payloads;
    },

    ackBatch(batchId: string): BatchRecord {
      return withTransaction(db, () => {
        const row = db
          .prepare(`SELECT * FROM batches WHERE id = ?`)
          .get(batchId) as unknown as BatchRow | undefined;
        if (!row) throw new BatchError(`Batch not found: ${batchId}`, 404);
        if (row.status === 'cancelled') {
          throw new BatchError('Cannot ack a cancelled batch', 409);
        }
        if (row.wait_for) {
          // A legacy clarification worker may already own the answer and finish the original first.
          const legacy = db.prepare(`SELECT r.batch_id FROM batches b JOIN reviews r ON r.card_id = b.question_card_id
            JOIN batches a ON a.id = r.batch_id WHERE b.id = ? AND a.status = 'claimed'`).get(batchId);
          if (!legacy || !finishClarificationHandoff(String(legacy.batch_id))) throw new BatchError('Cannot ack a waiting batch', 409);
        } else {
          finishClarificationHandoff(batchId);
        }
        db.prepare(`UPDATE batches SET status = 'acked' WHERE id = ?`).run(batchId);
        db.prepare(
          `UPDATE reviews SET publish_state = 'acked' WHERE batch_id = ? AND publish_state IN ('ready','claimed')`,
        ).run(batchId);
        return mapBatch(
          db.prepare(`SELECT * FROM batches WHERE id = ?`).get(batchId) as unknown as BatchRow,
        );
      }, true);
    },

    releaseBatch(batchId: string, input?: unknown): BatchRecord {
      const wait = input === undefined ? undefined : parseWait(input);
      const waitJson = wait ? JSON.stringify(wait) : null;
      return withTransaction(db, () => {
        const row = db
          .prepare(`SELECT * FROM batches WHERE id = ?`)
          .get(batchId) as unknown as BatchRow | undefined;
        if (!row) throw new BatchError(`Batch not found: ${batchId}`, 404);
        if (wait && row.status === 'ready' && row.wait_for === waitJson) return mapBatch(row);
        if (row.status !== 'claimed') {
          throw new BatchError(`Only claimed batches can be released (current: ${row.status})`, 409);
        }
        if (!wait && finishClarificationHandoff(batchId)) {
          return mapBatch(db.prepare('SELECT * FROM batches WHERE id = ?').get(batchId) as unknown as BatchRow);
        }
        let cardId: string | null = null;
        let answeredBatch: string | null = null;
        if (wait && 'question' in wait) {
          beforeQuestion?.(row.project, buildPayload(row).meta, wait.question);
          const legacy = db.prepare(`SELECT c.id, r.batch_id, a.status AS answer_status
            FROM cards c LEFT JOIN reviews r ON r.card_id = c.id AND r.publish_state != 'cancelled'
            LEFT JOIN batches a ON a.id = r.batch_id
            WHERE c.project = ? AND c.item_key = ? AND c.plain_summary = ? AND c.status != 'superseded'
            AND json_extract(c.meta_json, '$.source_batch_id') = ? AND json_extract(c.meta_json, '$.kind') = 'reviewdeck_clarification'
            ORDER BY c.created_at DESC LIMIT 1`).get(row.project, `clarify:${batchId}`, wait.question, batchId);
          if (legacy && !row.clarification_answer) {
            cardId = String(legacy.id);
            if (legacy.batch_id && legacy.answer_status !== 'claimed') answeredBatch = String(legacy.batch_id);
          } else {
            cardId = ulid();
            const key = `clarify:${batchId}:${cardId}`;
            const meta = { ...buildPayload(row).meta, assignee: 'human-decision', kind: 'reviewdeck_wait_question', card_type: 'decision', source_batch_id: batchId };
            db.prepare(`INSERT INTO cards (id, project, scope_key, item_key, version_num, revision, title, plain_summary, meta_json, status, created_at)
              VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, 'pending', ?)`)
              .run(cardId, row.project, key, key, cardId, `${row.project} ${row.scope_key} の確認`, wait.question, JSON.stringify(meta), new Date().toISOString());
          }
        }
        db.prepare(`UPDATE batches SET status = 'ready', claimed_by = NULL, claimed_at = NULL,
          wait_for = ?, question_card_id = ?, retry_count = retry_count + ? WHERE id = ?`)
          .run(waitJson, cardId, wait ? 0 : 1, batchId);
        db.prepare(
          `UPDATE reviews SET publish_state = 'ready' WHERE batch_id = ? AND publish_state = 'claimed'`,
        ).run(batchId);
        if (answeredBatch && !finishClarificationHandoff(answeredBatch)) throw new BatchError('Cannot adopt a mixed clarification batch', 409);
        return mapBatch(
          db.prepare(`SELECT * FROM batches WHERE id = ?`).get(batchId) as unknown as BatchRow,
        );
      }, true);
    },

    getStatus(opts: { staleMinutes?: number } = {}) {
      const staleMinutes = opts.staleMinutes ?? 60;
      const cutoff = new Date(Date.now() - staleMinutes * 60_000).toISOString();
      const ready = (
        db.prepare(`SELECT COUNT(*) AS cnt FROM batches WHERE status = 'ready' AND wait_for IS NULL`).get() as {
          cnt: number;
        }
      ).cnt;
      const claimed = (
        db.prepare(`SELECT COUNT(*) AS cnt FROM batches WHERE status = 'claimed'`).get() as {
          cnt: number;
        }
      ).cnt;
      const staleRows = db
        .prepare(
          `SELECT * FROM batches WHERE status = 'claimed' AND claimed_at <= ? ORDER BY claimed_at ASC`,
        )
        .all(cutoff) as unknown as BatchRow[];

      return {
        ready,
        claimed,
        stale_claims: staleRows.map(mapBatch),
      };
    },

    verifyScope(input) {
      const scopeKey =
        input.scope_key ?? (input.pr !== undefined ? `pr:${input.pr}` : 'default');
      const strict = Boolean(input.strict_revision);
      if (strict && !input.revision?.trim()) {
        throw new BatchError('strict_revision requires target revision', 400);
      }

      const rows = db
        .prepare(
          `SELECT c.item_key, c.status, c.revision, c.version_num,
                  (SELECT r.publish_state FROM reviews r
                   WHERE r.card_id = c.id AND r.publish_state != 'cancelled'
                   ORDER BY r.reviewed_at DESC LIMIT 1) AS review_publish_state
           FROM cards c
           WHERE c.project = ? AND c.scope_key = ? AND c.status != 'superseded'
           ORDER BY c.item_key ASC, c.version_num DESC`,
        )
        .all(input.project, scopeKey) as Array<{
        item_key: string;
        status: CardStatus;
        revision: string;
        version_num: number;
        review_publish_state: string | null;
      }>;

      // Deduplicate to latest version per item_key
      const latestByItem = new Map<string, (typeof rows)[number]>();
      for (const r of rows) {
        if (!latestByItem.has(r.item_key)) latestByItem.set(r.item_key, r);
      }

      let approvedAtTarget = 0;
      const approvedOnPrior: Array<{ item_key: string; revision: string }> = [];
      const unapproved: Array<{ item_key: string; status: CardStatus; revision: string }> = [];

      for (const card of latestByItem.values()) {
        const isConfirmedApproved =
          card.status === 'approved' &&
          card.review_publish_state !== null &&
          card.review_publish_state !== 'staged';

        if (!isConfirmedApproved) {
          unapproved.push({
            item_key: card.item_key,
            status: card.status,
            revision: card.revision,
          });
          continue;
        }
        if (!input.revision || card.revision === input.revision) {
          approvedAtTarget++;
        } else {
          approvedOnPrior.push({ item_key: card.item_key, revision: card.revision });
        }
      }

      const total = latestByItem.size;
      const allLatestApproved = total > 0 && unapproved.length === 0;
      const passed =
        allLatestApproved && (!strict || approvedOnPrior.length === 0);

      return {
        passed,
        project: input.project,
        scope_key: scopeKey,
        target_revision: input.revision,
        strict_revision: strict,
        total_items: total,
        all_latest_approved: allLatestApproved,
        approved_at_target_revision: approvedAtTarget,
        approved_on_prior_revision: approvedOnPrior,
        unapproved_items: unapproved,
      };
    },

    pruneOldRecords(olderThanDays: number) {
      const cutoff = new Date(Date.now() - olderThanDays * 86_400_000).toISOString();
      return withTransaction(db, () => {
        const delBatches = db
          .prepare(
            `DELETE FROM batches WHERE status IN ('acked', 'cancelled') AND created_at < ?`,
          )
          .run(cutoff);
        const delCards = db
          .prepare(
            `DELETE FROM cards WHERE status = 'superseded' AND created_at < ?`,
          )
          .run(cutoff);
        return {
          deleted_cards: Number(delCards.changes),
          deleted_batches: Number(delBatches.changes),
        };
      }, true);
    },
  };
}
