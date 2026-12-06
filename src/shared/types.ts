export const SCHEMA_VERSION = 1 as const;

export type CardStatus = 'pending' | 'deferred' | 'approved' | 'rejected' | 'superseded';
export type ReviewDecision = 'approved' | 'rejected';
export type ReviewSeverity = 'must_fix' | 'minor';
export type PublishState = 'staged' | 'ready' | 'claimed' | 'acked' | 'cancelled';
export type BatchStatus = 'ready' | 'claimed' | 'acked' | 'cancelled';
export type MediaKind = 'image' | 'compare' | 'video';

export interface ReasonCodeDef {
  code: string;
  label: string;
}

export const DEFAULT_REASON_CODES: readonly ReasonCodeDef[] = [
  { code: 'layout', label: 'レイアウト崩れ' },
  { code: 'copy', label: '文言・誤字' },
  { code: 'visual', label: 'デザイン違和感' },
  { code: 'behavior', label: '動作・挙動NG' },
  { code: 'mobile', label: 'スマホ表示NG' },
  { code: 'info', label: '情報不足・過多' },
  { code: 'spec', label: '要件とズレ' },
  { code: 'regression', label: '別箇所に影響' },
] as const;

export const REASON_LABEL_MAP: Record<string, string> = Object.fromEntries(
  DEFAULT_REASON_CODES.map((r) => [r.code, r.label]),
);

export interface HumanGate {
  kind: 'mfa' | 'physical' | 'billing' | 'irreversible' | 'release_approval';
  checked: string;
  reason: string;
  action: string;
}

export interface CardMeta {
  card_type?: string;
  human_gate?: HumanGate;
  kind?: string;
  source_batch_id?: string;
  reply_to_card_id?: string;
  repo?: string;
  pr_number?: number;
  pr_url?: string;
  issue_number?: number;
  issue_url?: string;
  branch?: string;
  assignee?: string;
  source_host?: string;
  orca?: Record<string, unknown>;
}

export interface CardMediaInput {
  kind: MediaKind;
  media_hash: string;
  before_media_hash?: string;
  mime_type: string;
  label?: string;
}

export interface CardMediaRecord extends CardMediaInput {
  id: string;
  sort_order: number;
}

export interface CreateCardInput {
  project: string;
  scope_key?: string;
  item_key: string;
  revision: string;
  title: string;
  plain_summary?: string;
  checklist?: string[];
  preview_url?: string;
  meta?: CardMeta;
  media?: CardMediaInput[];
}

export interface CardDetail {
  id: string;
  project: string;
  scope_key: string;
  item_key: string;
  version_num: number;
  revision: string;
  title: string;
  plain_summary?: string;
  checklist: string[];
  preview_url?: string;
  meta: CardMeta;
  status: CardStatus;
  supersedes_card_id?: string;
  previous_conclusion?: string;
  media: CardMediaRecord[];
  staged_review?: ReviewRecord;
  created_at: string;
}

export interface ReviewInput {
  decision: ReviewDecision;
  reason_codes?: string[];
  use_as_reference?: boolean;
  severity?: ReviewSeverity;
  comment?: string;
}

export interface ReviewRecord {
  id: string;
  card_id: string;
  card_revision: string;
  decision: ReviewDecision;
  reason_codes: string[];
  use_as_reference: boolean;
  severity: ReviewSeverity;
  comment: string;
  conclusion: string;
  publish_state: PublishState;
  batch_id?: string;
  reviewed_at: string;
}

export type BatchWait = { question: string } | { issue: string };
export interface ClarificationAnswer {
  question: string;
  decision: ReviewDecision;
  comment: string;
}

export interface BatchRecord {
  wait_for?: BatchWait;
  retry_count?: number;
  id: string;
  project: string;
  scope_key: string;
  assignee: string;
  status: BatchStatus;
  approved_count: number;
  rejected_count: number;
  claimed_by?: string;
  claimed_at?: string;
  created_at: string;
}

export interface BatchExportRejectedItem {
  card_id: string;
  item_key: string;
  version_num: number;
  revision: string;
  title: string;
  severity: ReviewSeverity;
  reasons: string[];
  comment?: string;
}

export interface BatchExportApprovedItem {
  item_key: string;
  version_num: number;
  revision: string;
  use_as_reference?: true;
  comment?: string;
}

export interface BatchExportPayload {
  status: BatchStatus | 'staged';
  cancelled_card_ids?: string[];
  retry_count?: number;
  wait_for?: BatchWait;
  clarification_answer?: ClarificationAnswer;
  schema_version: typeof SCHEMA_VERSION;
  batch_id: string;
  project: string;
  scope_key: string;
  meta: CardMeta;
  summary: {
    approved: number;
    rejected: number;
    remaining_unreviewed: number;
  };
  rejected_items: BatchExportRejectedItem[];
  approved_items: BatchExportApprovedItem[];
}

export interface VerifyResult {
  passed: boolean;
  project: string;
  scope_key: string;
  target_revision?: string;
  strict_revision: boolean;
  total_items: number;
  all_latest_approved: boolean;
  approved_at_target_revision: number;
  approved_on_prior_revision: Array<{ item_key: string; revision: string }>;
  unapproved_items: Array<{ item_key: string; status: CardStatus; revision: string }>;
}

export interface ScopeSummary {
  project: string;
  scope_key: string;
  meta: CardMeta;
  pending_count: number;
  deferred_count: number;
  staged_count: number;
  approved_count: number;
  rejected_count: number;
  latest_revision?: string;
  recent_conclusions: Array<{
    item_key: string;
    version_num: number;
    revision: string;
    decision: ReviewDecision;
    conclusion: string;
    publish_state: PublishState;
    reviewed_at: string;
  }>;
}
