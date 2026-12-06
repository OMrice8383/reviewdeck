import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import type { CreateCardInput, HumanGate } from '../shared/types.js';
import { CardValidationError } from './cardService.js';

const run = promisify(execFile);
export function directorPolicy() {
  const repos = new Map<string, string>();
  for (const repo of (process.env.REVIEWDECK_DIRECTOR_REPOS ?? '').split(',').map(s => s.trim()).filter(Boolean)) {
    const key = repo.split('/')[1]?.toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]*\/[a-z0-9][\w.-]*$/i.test(repo) || repos.has(key)) throw new Error('Invalid director repository allowlist');
    repos.set(key, repo);
    repos.set(repo.toLowerCase(), repo);
  }
  const script = process.env.REVIEWDECK_ORCHARD_NATIVE_MJS;
  if (script && (!path.isAbsolute(script) || !script.endsWith('.mjs'))) throw new Error('Invalid Orchard entry point');
  function repository(project: string) { return typeof project === 'string' ? repos.get(project.trim().toLowerCase()) : undefined; }
  async function invoke(args: string[]) {
    try {
      const { stdout } = await run(script ? process.execPath : 'orchard-native', script ? [script, ...args] : args, { shell: false, windowsHide: true, timeout: 8000, maxBuffer: 8192 });
      return JSON.parse(stdout);
    } catch { return undefined; } // ASVS 16.5.1: never return child diagnostics.
  }
  async function request(repo: string, issue: unknown, message: string) {
    if (issue !== undefined && !(typeof issue === 'number' && Number.isSafeInteger(issue) && issue > 0)) throw new CardValidationError('Invalid director issue');
    const category = /鍵|キー|秘密|パスワード|credential|secret|token|password|\bkey\b/i.test(message) ? 'credential'
      : /ログイン|login|sign[ -]?in/i.test(message) ? 'login' : /画面|screen/i.test(message) ? 'screen' : 'technical';
    // ASVS 1.2.5, 16.2.5: fixed command, configured repo, bounded argv; never pass or log card text or stderr.
    const args = ['director-request', '--repo', repo, ...(issue === undefined ? [] : ['--issue', String(issue)]), '--category', category, '--source', 'reviewdeck'];
    const r = await invoke(args);
    if (r?.ok === true && typeof r.request_id === 'string' && /^[a-z0-9_-]{1,128}$/i.test(r.request_id) && ['pending','assigned','accepted','resolved','human_required'].includes(r.status)) {
      return { ok: true, request_id: r.request_id as string, status: r.status as string };
    }
    throw new DirectorUnavailable();
  }
  async function proof(id: unknown) {
    if (!repos.size || typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return;
    const r = await invoke(['director-card-proof','--request-id',id]);
    const repo = repository(r?.repo);
    if (!repo || repo.toLowerCase() !== r.repo.toLowerCase() || r.ok !== true || r.request_id !== id || r.status !== 'human_required' || !Number.isSafeInteger(r.evidence) || r.evidence < 1 || !Number.isSafeInteger(r.issue) || r.issue < 1) return;
    return personalCard(repo, r.issue, id, r.evidence, r.human_gate);
  }
  return { repository, request, proof };
}
export class DirectorUnavailable extends Error {}
export function decisionInput(c: CreateCardInput) {
  const legacy = c as CreateCardInput & { assignee?: string; card_type?: string };
  if (!c.media?.length && /[?？]|判断(?:不能|できません)|どう進め|確認してほしい/.test(cardText(c))) return true;
  return [legacy.assignee, c.meta?.assignee].some(x => String(x).trim().toLowerCase() === 'human-decision') ||
    [legacy.card_type, c.meta?.card_type, c.meta?.kind].some(x => ['decision','human_question','reviewdeck_clarification','reviewdeck_wait_question'].includes(String(x).trim().toLowerCase())) ||
    !!c.meta?.human_gate || !!c.meta?.source_batch_id || /^(ask|clarify):/i.test(c.item_key) || technicalQuestion.test(cardText(c));
}
export function cardText(c: CreateCardInput) { return [c.title, c.plain_summary, ...(c.checklist ?? [])].join(' '); }
const technicalQuestion = /どの画面(?:を使|が対象|ですか)|(?:対象画面|鍵|キー)(?:は|の場所|の所在).{0,10}(?:どれ|どこ|教え|不明)|ログイン(?:済み|できますか|できていますか|していますか)|(?:認証コード|パスワード).{0,12}(?:知らせて|教えて|送って)|which screen (?:should|do)|where (?:is|are).{0,12}(?:key|credential)|are you logged in/i;

// A positive grammar for each personal action, not just four nonempty fields.
// Unknown wording falls back to investigation. Never publish sender title, URLs, arbitrary meta or media.
const gateRules: Record<HumanGate['kind'], [RegExp, RegExp, RegExp]> = {
  mfa: [/本人確認|認証通知|二段階認証/, /本人|登録者/, /^(?:今届いた|届いた|本人の端末に届いた)?(?:認証)?通知(?:の[「『]?(?:許可|承認)[」』]?を(?:押して|タップして)|を承認して)ください。?$/],
  physical: [/現地|配線|実機|電源|機器/, /現地|その場|手元/, /^(?:現地の|店の|端末の)?(?:電源|ケーブル|ボタン)を(?:押して|入れて|抜いて|挿して|つないで)ください。?$/],
  billing: [/請求|支払|課金|購入/, /契約者|本人|支払者/, /^(?:今回の|この)?(?:支払い?|購入|請求|課金)を(?:承認|確定)してください。?$/],
  irreversible: [/実データ|復元|取り消|削除/, /戻せ|取り消せ|復元でき/, /^(?:今回の|この|実データの)?(?:削除|消去|取り消せない操作)を(?:承認|確定)してください。?$/],
  release_approval: [/配布|ブラウザ|実機/, /明示|本人|責任者/, /^(?:TestFlightの)?(?:まとめ|一括)配布を承認してください。?$/],
};
function personalCard(repo: string, issue: number, id: string, evidence: number, g?: HumanGate): CreateCardInput | undefined {
  if (!g || typeof g.kind !== 'string' || !Object.hasOwn(gateRules, g.kind)) return;
  const fields = [g.checked, g.reason, g.action];
  if (!fields.every((s,i) => typeof s === 'string' && s.length <= 80 && /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々「」『』、]+。?$/u.test(s.replace(/TestFlight/g, '配布')) && gateRules[g.kind][i].test(s))) return;
  const text = fields.join(' ');
  if (technicalQuestion.test(text) || /教えて|わからない|判断不能|鍵|パスワード|コード|秘密|トークン/.test(text)) return;
  if ((g.kind === 'release_approval' || /test\s*flight|テストフライト/i.test(text)) &&
      !(g.kind === 'release_approval' && repo.toLowerCase() === 'omrice8383/deep-os' && issue === 620)) return;
  if (!/確認済み|確認した|確認しました|確かめました/.test(g.checked) || !/しか|だけ|必要|できな|できま|戻せ|取り消せ/.test(g.reason)) return;
  const gate = { kind: g.kind, checked: g.checked, reason: g.reason, action: g.action };
  return {
    project: repo.split('/')[1], scope_key: `director:${id}`, item_key: `ask:${repo}#${issue}`, revision: String(evidence),
    title: '本人の操作が必要です', plain_summary: fields.map(s => s.replace(/。$/, '')).join('。'),
    meta: { assignee: 'human-decision', card_type: 'decision', human_gate: gate, repo, issue_number: issue },
  };
}
