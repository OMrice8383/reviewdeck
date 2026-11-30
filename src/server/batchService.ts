import type { DatabaseSync } from 'node:sqlite';
import { withTransaction } from './db.js';
import {
  SCHEMA_VERSION,
  type BatchExportApprovedItem,
  type BatchExportPayload,
  type BatchExportRejectedItem,
  type BatchRecord,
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
  releaseBatch(batchId: string): BatchRecord;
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

export function createBatchService(db: DatabaseSync): BatchService {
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
    listReady(filter: BatchFilter = {}): BatchRecord[] {
      const { where, params } = buildWhereFromFilter(filter, { clause: `status = 'ready'` });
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
      const { where, params } = buildWhereFromFilter(filter, status);
      const rows = db
        .prepare(`SELECT * FROM batches ${where} ORDER BY created_at DESC`)
        .all(...params) as unknown as BatchRow[];
      return rows.map(mapBatch);
    },

    claimBatches(opts: ClaimOptions = {}) {
      const claimedBy = opts.claimed_by?.trim() || 'agent';
      const now = new Date().toISOString();

      return withTransaction(db, () => {
        const { where, params } = buildWhereFromFilter(opts, { clause: `status = 'ready'` });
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
          payloads.push(buildPayload(row, Boolean(opts.only_rejected)));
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
            : { clause: `status = 'ready'` };

      const { where, params } = buildWhereFromFilter(opts, status);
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
        db.prepare(`UPDATE batches SET status = 'acked' WHERE id = ?`).run(batchId);
        db.prepare(
          `UPDATE reviews SET publish_state = 'acked' WHERE batch_id = ? AND publish_state IN ('ready','claimed')`,
        ).run(batchId);
        return mapBatch(
          db.prepare(`SELECT * FROM batches WHERE id = ?`).get(batchId) as unknown as BatchRow,
        );
      }, true);
    },

    releaseBatch(batchId: string): BatchRecord {
      return withTransaction(db, () => {
        const row = db
          .prepare(`SELECT * FROM batches WHERE id = ?`)
          .get(batchId) as unknown as BatchRow | undefined;
        if (!row) throw new BatchError(`Batch not found: ${batchId}`, 404);
        if (row.status !== 'claimed') {
          throw new BatchError(`Only claimed batches can be released (current: ${row.status})`, 409);
        }
        db.prepare(
          `UPDATE batches SET status = 'ready', claimed_by = NULL, claimed_at = NULL WHERE id = ?`,
        ).run(batchId);
        db.prepare(
          `UPDATE reviews SET publish_state = 'ready' WHERE batch_id = ? AND publish_state = 'claimed'`,
        ).run(batchId);
        return mapBatch(
          db.prepare(`SELECT * FROM batches WHERE id = ?`).get(batchId) as unknown as BatchRow,
        );
      }, true);
    },

    getStatus(opts: { staleMinutes?: number } = {}) {
      const staleMinutes = opts.staleMinutes ?? 60;
      const cutoff = new Date(Date.now() - staleMinutes * 60_000).toISOString();
      const ready = (
        db.prepare(`SELECT COUNT(*) AS cnt FROM batches WHERE status = 'ready'`).get() as {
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
