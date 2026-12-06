import type { DatabaseSync } from 'node:sqlite';
import { ulid } from 'ulid';
import { withTransaction } from './db.js';
import type { MediaStore } from './mediaStore.js';
import { lintPlainJapanese } from '../shared/plainTextLint.js';
import type {
  CardDetail,
  CardMediaRecord,
  CardMeta,
  CardStatus,
  CreateCardInput,
  ReviewRecord,
  ScopeSummary,
} from '../shared/types.js';

export class CardValidationError extends Error {
  readonly statusCode = 400 as const;

  constructor(message: string) {
    super(message);
    this.name = 'CardValidationError';
  }
}

interface CardRow {
  id: string;
  project: string;
  scope_key: string;
  item_key: string;
  version_num: number;
  revision: string;
  title: string;
  plain_summary: string | null;
  checklist_json: string;
  preview_url: string | null;
  meta_json: string;
  status: CardStatus;
  supersedes_card_id: string | null;
  created_at: string;
}

interface MediaRow {
  id: string;
  card_id: string;
  sort_order: number;
  kind: 'image' | 'compare' | 'video';
  media_hash: string;
  before_media_hash: string | null;
  mime_type: string;
  label: string | null;
}

interface ReviewRow {
  id: string;
  card_id: string;
  card_revision: string;
  decision: 'approved' | 'rejected';
  reason_codes_json: string;
  use_as_reference: number;
  severity: 'must_fix' | 'minor';
  comment: string;
  conclusion: string;
  publish_state: 'staged' | 'ready' | 'claimed' | 'acked' | 'cancelled';
  batch_id: string | null;
  reviewed_at: string;
}

export function deriveScopeKey(input: CreateCardInput): string {
  if (input.scope_key?.trim()) return input.scope_key.trim();
  if (input.meta?.pr_number !== undefined) return `pr:${input.meta.pr_number}`;
  if (input.meta?.issue_number !== undefined) return `issue:${input.meta.issue_number}`;
  if (input.meta?.branch?.trim()) return `branch:${input.meta.branch.trim()}`;
  return 'default';
}

function validateHttpUrl(url: string | undefined, fieldName: string): string | null {
  if (!url?.trim()) return null;
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    throw new CardValidationError(`Invalid ${fieldName}: ${url}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new CardValidationError(`Unsupported ${fieldName} protocol: ${parsed.protocol}`);
  }
  return parsed.toString();
}

function mapReviewRow(row: ReviewRow): ReviewRecord {
  return {
    id: row.id,
    card_id: row.card_id,
    card_revision: row.card_revision,
    decision: row.decision,
    reason_codes: JSON.parse(row.reason_codes_json) as string[],
    use_as_reference: row.use_as_reference === 1,
    severity: row.severity,
    comment: row.comment,
    conclusion: row.conclusion,
    publish_state: row.publish_state,
    batch_id: row.batch_id ?? undefined,
    reviewed_at: row.reviewed_at,
  };
}

export interface CardFilter {
  project?: string;
  scope_key?: string;
  status?: CardStatus | 'active' | 'undoable';
  pr?: number;
  assignee?: string;
}

export interface CardService {
  createCards(
    inputs: CreateCardInput[],
    opts?: { force?: boolean },
  ): { cards: CardDetail[]; warnings: Array<{ item_key: string; messages: string[] }> };
  listCards(filter?: CardFilter): CardDetail[];
  getCard(id: string): CardDetail | null;
  listScopes(): ScopeSummary[];
}

export function createCardService(db: DatabaseSync, mediaStore: MediaStore): CardService {
  const selectCardStmt = db.prepare(`SELECT * FROM cards WHERE id = ?`);
  const selectMediaStmt = db.prepare(
    `SELECT * FROM card_media WHERE card_id = ? ORDER BY sort_order ASC`,
  );
  const selectStagedReviewStmt = db.prepare(
    `SELECT * FROM reviews WHERE card_id = ? AND publish_state = 'staged' ORDER BY reviewed_at DESC LIMIT 1`,
  );
  const selectLatestConclusionStmt = db.prepare(
    `SELECT conclusion FROM reviews WHERE card_id = ? ORDER BY reviewed_at DESC LIMIT 1`,
  );

  function hydrate(row: CardRow): CardDetail {
    const mediaRows = selectMediaStmt.all(row.id) as unknown as MediaRow[];
    const media: CardMediaRecord[] = mediaRows.map((m) => ({
      id: m.id,
      sort_order: m.sort_order,
      kind: m.kind,
      media_hash: m.media_hash,
      before_media_hash: m.before_media_hash ?? undefined,
      mime_type: m.mime_type,
      label: m.label ?? undefined,
    }));

    const staged = selectStagedReviewStmt.get(row.id) as unknown as ReviewRow | undefined;
    let previousConclusion: string | undefined;
    if (row.supersedes_card_id) {
      const prev = selectLatestConclusionStmt.get(row.supersedes_card_id) as
        | { conclusion: string }
        | undefined;
      if (prev?.conclusion) previousConclusion = prev.conclusion;
    }

    return {
      id: row.id,
      project: row.project,
      scope_key: row.scope_key,
      item_key: row.item_key,
      version_num: row.version_num,
      revision: row.revision,
      title: row.title,
      plain_summary: row.plain_summary ?? undefined,
      checklist: JSON.parse(row.checklist_json) as string[],
      preview_url: row.preview_url ?? undefined,
      meta: JSON.parse(row.meta_json) as CardMeta,
      status: row.status,
      supersedes_card_id: row.supersedes_card_id ?? undefined,
      previous_conclusion: previousConclusion,
      media,
      staged_review: staged ? mapReviewRow(staged) : undefined,
      created_at: row.created_at,
    };
  }

  function getCard(id: string): CardDetail | null {
    const row = selectCardStmt.get(id) as unknown as CardRow | undefined;
    return row ? hydrate(row) : null;
  }

  return {
    createCards(inputs: CreateCardInput[], opts: { force?: boolean } = {}) {
      if (!Array.isArray(inputs) || inputs.length === 0) {
        throw new CardValidationError('At least one card is required');
      }

      const warnings: Array<{ item_key: string; messages: string[] }> = [];
      const createdIds: string[] = [];
      const purgeCandidates: string[] = [];

      withTransaction(db, () => {
        for (const raw of inputs) {
          const project = raw.project?.trim();
          const itemKey = raw.item_key?.trim();
          const revision = raw.revision?.trim();
          const title = raw.title?.trim();
          if (!project || !itemKey || !revision || !title) {
            throw new CardValidationError(
              'Fields project, item_key, revision, and title are required',
            );
          }

          const scopeKey = deriveScopeKey(raw);
          const previewUrl = validateHttpUrl(raw.preview_url, 'preview_url');
          const plainSummary = raw.plain_summary?.trim() || null;
          const checklist = (raw.checklist ?? []).map((c) => c.trim()).filter(Boolean);
          const meta: CardMeta = { ...(raw.meta ?? {}) };
          if (meta.pr_url !== undefined) {
            meta.pr_url = validateHttpUrl(meta.pr_url, 'meta.pr_url') ?? undefined;
          }
          if (meta.issue_url !== undefined) {
            meta.issue_url = validateHttpUrl(meta.issue_url, 'meta.issue_url') ?? undefined;
          }

          const isDecisionCard =
            String(meta.assignee ?? '').trim().toLowerCase() === 'human-decision'
            || String((meta as Record<string, unknown>).card_type ?? '').trim().toLowerCase() === 'decision';
          const mediaList = raw.media ?? [];
          if (!isDecisionCard && mediaList.length === 0) {
            throw new CardValidationError(
              'Visual review cards require at least one image or video (--image / --before & --after / --video). For text-only human decisions, use --assignee human-decision.',
            );
          }
          if (isDecisionCard && !plainSummary) {
            throw new CardValidationError(
              'Decision cards (--assignee human-decision) require plain_summary explaining what the human needs to decide or do in plain Japanese.',
            );
          }

          const lintWarnings = lintPlainJapanese({
            title,
            plain_summary: plainSummary,
            checklist,
          });
          if (lintWarnings.length > 0) {
            warnings.push({ item_key: itemKey, messages: lintWarnings });
          }

          const latest = db
            .prepare(
              `SELECT * FROM cards WHERE project = ? AND scope_key = ? AND item_key = ? ORDER BY version_num DESC LIMIT 1`,
            )
            .get(project, scopeKey, itemKey) as unknown as CardRow | undefined;

          if (latest && latest.revision === revision && latest.status !== 'superseded' && !opts.force) {
            createdIds.push(latest.id);
            continue;
          }

          let versionNum = 1;
          let supersedesId: string | null = null;

          if (latest) {
            versionNum = latest.version_num + 1;
            supersedesId = latest.id;

            // Supersede any non-superseded prior cards for this logical item
            const priorActive = db
              .prepare(
                `SELECT id FROM cards WHERE project = ? AND scope_key = ? AND item_key = ? AND status != 'superseded'`,
              )
              .all(project, scopeKey, itemKey) as Array<{ id: string }>;

            for (const prior of priorActive) {
              db.prepare(`UPDATE cards SET status = 'superseded' WHERE id = ?`).run(prior.id);

              // Cancel unclaimed (staged/ready) reviews on superseded card
              const affectedBatches = db
                .prepare(
                  `SELECT DISTINCT batch_id FROM reviews WHERE card_id = ? AND publish_state IN ('staged','ready') AND batch_id IS NOT NULL`,
                )
                .all(prior.id) as Array<{ batch_id: string }>;

              db.prepare(
                `UPDATE reviews SET publish_state = 'cancelled' WHERE card_id = ? AND publish_state IN ('staged','ready')`,
              ).run(prior.id);

              for (const { batch_id } of affectedBatches) {
                const counts = db
                  .prepare(
                    `SELECT
                       COUNT(*) AS cnt,
                       SUM(CASE WHEN decision = 'approved' THEN 1 ELSE 0 END) AS approved_cnt,
                       SUM(CASE WHEN decision = 'rejected' THEN 1 ELSE 0 END) AS rejected_cnt
                     FROM reviews WHERE batch_id = ? AND publish_state != 'cancelled'`,
                  )
                  .get(batch_id) as { cnt: number; approved_cnt: number | null; rejected_cnt: number | null };
                if (counts.cnt === 0) {
                  db.prepare(
                    `UPDATE batches SET status = 'cancelled', approved_count = 0, rejected_count = 0 WHERE id = ? AND status = 'ready'`,
                  ).run(batch_id);
                } else {
                  db.prepare(
                    `UPDATE batches SET approved_count = ?, rejected_count = ? WHERE id = ? AND status = 'ready'`,
                  ).run(counts.approved_cnt ?? 0, counts.rejected_cnt ?? 0, batch_id);
                }
              }

              purgeCandidates.push(...mediaStore.detachCardMedia(prior.id));
            }
          }

          const cardId = ulid();
          const now = new Date().toISOString();
          db.prepare(
            `INSERT INTO cards (id, project, scope_key, item_key, version_num, revision, title, plain_summary, checklist_json, preview_url, meta_json, status, supersedes_card_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
          ).run(
            cardId,
            project,
            scopeKey,
            itemKey,
            versionNum,
            revision,
            title,
            plainSummary,
            JSON.stringify(checklist),
            previewUrl,
            JSON.stringify(meta),
            supersedesId,
            now,
          );

          for (let i = 0; i < mediaList.length; i++) {
            const m = mediaList[i];
            db.prepare(
              `INSERT INTO card_media (id, card_id, sort_order, kind, media_hash, before_media_hash, mime_type, label)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            ).run(
              ulid(),
              cardId,
              i,
              m.kind,
              m.media_hash,
              m.before_media_hash ?? null,
              m.mime_type,
              m.label ?? null,
            );
          }

          createdIds.push(cardId);
        }
      }, true);

      if (purgeCandidates.length > 0) {
        mediaStore.purgeUnreferenced(purgeCandidates);
      }

      return {
        cards: createdIds.map((id) => getCard(id)!),
        warnings,
      };
    },

    listCards(filter: CardFilter = {}): CardDetail[] {
      const clauses: string[] = [];
      const params: Array<string | number> = [];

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
      if (filter.status === 'active') {
        clauses.push(`status IN ('pending', 'deferred')`);
      } else if (filter.status === 'undoable') {
        clauses.push("status IN ('approved', 'rejected') AND EXISTS (SELECT 1 FROM reviews WHERE card_id = cards.id AND publish_state = 'staged')");
      } else if (filter.status) {
        clauses.push('status = ?');
        params.push(filter.status);
      }

      const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      // Put pending before deferred, oldest first for predictable queue order
      const orderBy =
        filter.status === 'active'
          ? `ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created_at ASC`
          : filter.status === 'undoable'
            ? `ORDER BY (SELECT MAX(reviewed_at) FROM reviews WHERE card_id = cards.id AND publish_state = 'staged') DESC, id DESC`
            : `ORDER BY created_at DESC`;

      const rows = db.prepare(`SELECT * FROM cards ${where} ${orderBy}`).all(...params) as unknown as CardRow[];
      let hydrated = rows.map(hydrate);
      if (filter.assignee) {
        hydrated = hydrated.filter((c) => (c.meta.assignee ?? '') === filter.assignee);
      }
      return hydrated;
    },

    getCard,

    listScopes(): ScopeSummary[] {
      const rows = db
        .prepare(
          `SELECT c.*,
                  r.decision AS rev_decision,
                  r.conclusion AS rev_conclusion,
                  r.publish_state AS rev_publish_state,
                  r.reviewed_at AS rev_reviewed_at
           FROM cards c
           LEFT JOIN reviews r
             ON r.id = (
               SELECT r2.id FROM reviews r2
               WHERE r2.card_id = c.id AND r2.publish_state != 'cancelled'
               ORDER BY r2.reviewed_at DESC LIMIT 1
             )
           WHERE c.status != 'superseded'
           ORDER BY c.created_at DESC`,
        )
        .all() as unknown as Array<
        CardRow & {
          rev_decision: 'approved' | 'rejected' | null;
          rev_conclusion: string | null;
          rev_publish_state: 'staged' | 'ready' | 'claimed' | 'acked' | 'cancelled' | null;
          rev_reviewed_at: string | null;
        }
      >;

      const scopeMap = new Map<string, ScopeSummary>();

      for (const row of rows) {
        const key = `${row.project}::${row.scope_key}`;
        let summary = scopeMap.get(key);
        if (!summary) {
          summary = {
            project: row.project,
            scope_key: row.scope_key,
            meta: JSON.parse(row.meta_json) as CardMeta,
            pending_count: 0,
            deferred_count: 0,
            staged_count: 0,
            approved_count: 0,
            rejected_count: 0,
            latest_revision: row.revision,
            recent_conclusions: [],
          };
          scopeMap.set(key, summary);
        }

        if (row.status === 'pending') summary.pending_count++;
        else if (row.status === 'deferred') summary.deferred_count++;
        else if (row.status === 'approved') summary.approved_count++;
        else if (row.status === 'rejected') summary.rejected_count++;

        if (row.rev_decision && row.rev_publish_state && row.rev_reviewed_at) {
          if (row.rev_publish_state === 'staged') summary.staged_count++;
          if (summary.recent_conclusions.length < 15) {
            summary.recent_conclusions.push({
              item_key: row.item_key,
              version_num: row.version_num,
              revision: row.revision,
              decision: row.rev_decision,
              conclusion: row.rev_conclusion ?? '',
              publish_state: row.rev_publish_state,
              reviewed_at: row.rev_reviewed_at,
            });
          }
        }
      }

      return [...scopeMap.values()];
    },
  };
}
