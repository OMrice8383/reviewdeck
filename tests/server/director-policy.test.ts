import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../../src/server/app.js';

// Real HTTP and child-process boundaries; never launch Orchard or use a live card store.
describe('opt-in director handoff', () => {
  let dir: string, service: ReturnType<typeof createApp>;
  const receipt = { ok: true, request_id: 'req-123', status: 'pending' };
  const card = { project: 'deep-os', item_key: 'ask', revision: 'old', title: 'ログインできますか', plain_summary: 'sentinel-private', meta: { assignee: 'human-decision', issue_number: 17 } };
  const post = (url: string, body: unknown) => service.app.request('/api/v1/' + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-policy-'));
    const stub = path.join(dir, 'receiver.mjs');
    fs.writeFileSync(stub, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(path.join(dir,'argv'))}, JSON.stringify(process.argv.slice(2))); console.log(${JSON.stringify(JSON.stringify(receipt))});`);
    vi.stubEnv('REVIEWDECK_DIRECTOR_REPOS', 'OMrice8383/deep-os');
    vi.stubEnv('REVIEWDECK_ORCHARD_NATIVE_MJS', stub);
    service = createApp({ dataDir: dir });
  });
  afterEach(() => { service.close(); vi.unstubAllEnvs(); fs.rmSync(dir, { recursive: true, force: true }); });
  const mfa = { kind: 'mfa', checked: '登録済みアカウントで本人確認画面まで確認済み', reason: '登録者の端末でしか承認できません', action: '今届いた認証通知の「許可」を押してください' };
  const gated = (gate = mfa) => ({ ...card, title: '本人の操作が必要です', plain_summary: gate.action, meta: { ...card.meta, human_gate: gate } });
  const id = 'e3008f7d-a98f-4cff-892f-455bad575248';
  const proof = { ok: true, status: 'human_required', request_id: id, repo: 'OMrice8383/deep-os', issue: 17, evidence: 13, human_gate: mfa };
  function stubProof(payload: unknown) {
    fs.writeFileSync(path.join(dir,'receiver.mjs'), `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(path.join(dir,'argv'))}, JSON.stringify(process.argv.slice(2))); console.log(${JSON.stringify(JSON.stringify(payload))})`);
  }
  function authenticated() { service.close(); service = createApp({ dataDir: dir, token: 'test-only' }); }
  const personal = (body: unknown, auth = 'test-only') => service.app.request('/api/v1/director/personal-card', { method: 'POST', headers: { 'content-type':'application/json', authorization:'Bearer ' + auth }, body: JSON.stringify(body) });
  it('requires configured bearer, live proof, and only an opaque ID; repeated publication returns the same card', async () => {
    stubProof(proof);
    expect((await personal({ request_id:id })).status).toBe(404);
    authenticated();
    expect((await personal({ request_id:id }, 'wrong')).status).toBe(401);
    for (const body of [{ request_id: 'not-uuid' }, { request_id:id, human_gate:mfa }]) expect((await personal(body)).status).toBe(404);
    expect(fs.existsSync(path.join(dir,'argv'))).toBe(false);
    const made = await personal({ request_id:id }); expect(made.status).toBe(201);
    const result = await made.json(); expect(result).toEqual({ ok:true, request_id:id, card_id:expect.any(String) });
    expect(JSON.parse(fs.readFileSync(path.join(dir,'argv'),'utf8'))).toEqual(['director-card-proof','--request-id',id]);
    const again = await personal({ request_id:id }); expect(again.status).toBe(200); expect(await again.json()).toEqual(result);
    const listed = await service.app.request('/api/v1/cards',{headers:{authorization:'Bearer test-only'}});
    const { cards } = await listed.json(); expect(cards).toHaveLength(1); expect(cards[0].meta.human_gate).toEqual(mfa);
  });
  it.each([{ request_id:'wrong' }, { repo:'unknown/repo' }, { repo:'deep-os' }, { issue:0 }, { evidence:'sentinel-private' }, { status:'resolved' }, { human_gate:{...mfa, action:'対象画面を教えてください'} }, { ok:false }])('cannot publish inconsistent proof or technical questions', async patch => {
    authenticated(); stubProof({ ...proof,...patch });
    const res = await personal({ request_id:id }); expect(res.status).toBe(404); expect(await res.text()).not.toContain('sentinel-private');
  });
  it.each([
    gated(),
    { ...card, title: '判断できません', plain_summary: 'どう進めますか？', meta: { assignee: 'auto' } },
    { ...gated(), title: '対象画面はどれですか' },
    { ...gated(), plain_summary: '認証コードを教えてください' },
    gated({ ...mfa, action: '使う画面を決めてください' }),
    gated({ ...mfa, checked: '確認済み', reason: '必要だから' }),
    { ...gated(), title: 'TestFlight 実機の操作' },
    { ...gated(), meta: { ...gated().meta, category: 'testflight' } },
    { ...gated(), plain_summary: '設定の方針を判断してください。' + mfa.action },
    { ...card, meta: { kind: 'reviewdeck_clarification', issue_number: 17 } },
    { ...card, meta: { card_type: 'decision' } },
  ])('never treats a label or filled schema as personal evidence', async input => {
    expect((await post('cards', input)).status).toBe(202);
    expect(await (await service.app.request('/api/v1/cards')).json()).toEqual({ cards: [] });
  });
  it('only the proof for the parent can authorize release approval', async () => {
    authenticated();
    const gate = { kind:'release_approval', checked:'ブラウザで配布内容を確認済み', reason:'配布には本人の明示承認が必要です', action:'一括配布を承認してください' };
    stubProof({ ...proof, human_gate:gate }); expect((await personal({request_id:id})).status).toBe(404);
    stubProof({ ...proof, human_gate:gate, issue:620 }); expect((await personal({request_id:id})).status).toBe(201);
  });
  it.each(['console.log("not JSON")', 'console.log(JSON.stringify({ok:true,status:"assigned"}))', 'console.error("sentinel-private");process.exit(1)'])('fails closed on invalid receipts or execution failure', async source => {
    fs.writeFileSync(path.join(dir,'receiver.mjs'),source);
    const res = await post('cards',card); expect(res.status).toBe(503); expect(await res.text()).not.toContain('sentinel-private');
    expect(await (await service.app.request('/api/v1/cards')).json()).toEqual({ cards: [] });
  });
  it('does not start a process or commit a partial manifest on invalid inputs', async () => {
    for (const meta of [{ ...card.meta, issue_number: -7 }, { ...card.meta, issue_number: '--config' }, { ...card.meta, repo: 'other/repo' }]) expect((await post('cards', { ...card, meta })).status).toBe(400);
    expect((await post('cards', [gated(), card])).status).toBe(409);
    const res = await post('batches/sentinel-private/release', { wait_for: { question: 'sentinel-private' } });
    expect(res.status).toBe(404); expect(await res.text()).not.toContain('sentinel-private');
    expect(fs.existsSync(path.join(dir,'argv'))).toBe(false);
    expect(await (await service.app.request('/api/v1/cards')).json()).toEqual({ cards: [] });
  });
  it('leaves an unlisted project on the existing card path', async () => {
    expect((await post('cards', { ...card, project: 'deep-os-other' })).status).toBe(201);
    expect(fs.existsSync(path.join(dir,'argv'))).toBe(false);
  });
  it('keeps actual login and verification-screen visual reviews in the human deck', async () => {
    const form = new FormData(); form.append('file', new Blob([new Uint8Array([1])], { type: 'image/png' }), 'v.png');
    const { hash } = await (await service.app.request('/api/v1/media', { method: 'POST', body: form })).json();
    const res = await post('cards', { ...card, title: '認証コード画面の文字', plain_summary: 'ログイン画面の文字は読みやすいですか？', meta: { assignee: 'auto' }, media: [{ kind: 'image', mime_type: 'image/png', media_hash: hash }] });
    expect(res.status).toBe(201); expect(fs.existsSync(path.join(dir,'argv'))).toBe(false);
  });
  it('does not turn a second unrelated instruction in an action into a personal request', async () => {
    expect((await post('cards', gated({ ...mfa, action: '対象を選んでから通知の許可を押してください' }))).status).toBe(202);
  });
  it('does not supersede or cancel existing swipes and batches when an old worker retries with force', async () => {
    service.close(); vi.stubEnv('REVIEWDECK_DIRECTOR_REPOS', ''); service = createApp({ dataDir: dir });
    const original = (await (await post('cards', card)).json()).cards[0];
    await post(`cards/${original.id}/review`, { decision: 'approved', comment: '確認済み' });
    await post('batches/publish', { project: card.project });
    const before = await (await service.app.request('/api/v1/batches')).json();
    service.close(); vi.stubEnv('REVIEWDECK_DIRECTOR_REPOS', 'OMrice8383/deep-os'); service = createApp({ dataDir: dir });
    expect((await post('cards', { cards:[{ ...card, revision:'retry' }], force:true })).status).toBe(202);
    expect(await (await service.app.request('/api/v1/batches')).json()).toEqual(before);
    const { cards } = await (await service.app.request('/api/v1/cards')).json(); expect(cards).toHaveLength(1); expect(cards[0].status).toBe('approved');
  });
  it('holds a claimed batch on a new wait-question; no card, question, or false release', async () => {
    const visual = { ...card, title: 'ボタンの余白', plain_summary: '余白の見え方', meta: { issue_number: 17 }, media: [{ kind: 'image', mime_type: 'image/png', media_hash: 'a'.repeat(64) }] };
    const form = new FormData(); form.append('file', new Blob([new Uint8Array([1])], { type: 'image/png' }), 'v.png');
    const { hash } = await (await service.app.request('/api/v1/media', { method: 'POST', body: form })).json(); visual.media[0].media_hash = hash;
    const made = await post('cards', visual); expect(made.status).toBe(201);
    const id = (await made.json()).cards[0].id;
    await post(`cards/${id}/review`, { decision: 'approved' }); await post('batches/publish', { project: card.project });
    const batchId = (await (await post('batches/claim', { project: card.project })).json()).batch_id;
    const res = await post(`batches/${batchId}/release`, { wait_for: { question: '鍵の所在は？ sentinel-private' } });
    expect(res.status).toBe(409); expect((await res.json()).request_id).toBe('req-123');
    expect(JSON.parse(fs.readFileSync(path.join(dir,'argv'), 'utf8')).slice(-4)).toEqual(['--category','credential','--source','reviewdeck']);
    expect((await (await service.app.request('/api/v1/status')).json()).claimed).toBe(1);
    expect((await (await service.app.request('/api/v1/cards')).json()).cards).toHaveLength(1);
    expect(await (await service.app.request('/api/v1/batches/waiting')).json()).toEqual({ batches: [] });
  });
  it('intercepts old push before storage; only fixed argv and a durable receipt cross boundaries', async () => {
    const res = await post('cards', { cards: [card], force: true });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ cards: [], director_request: receipt });
    expect(JSON.parse(fs.readFileSync(path.join(dir,'argv'), 'utf8'))).toEqual(['director-request','--repo','OMrice8383/deep-os','--issue','17','--category','login','--source','reviewdeck']);
    expect(await (await service.app.request('/api/v1/cards')).json()).toEqual({ cards: [] });
  });
});
