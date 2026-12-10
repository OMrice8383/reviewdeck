import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../../src/server/app.js';

describe('HTTP API and Range media streaming', () => {
  it('enforces optional Bearer token on /api/v1/* except /health', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-auth-'));
    const { app, close } = createApp({ dataDir: dir, token: 'secret-tok' });

    expect((await app.request('/api/v1/health')).status).toBe(200);
    expect((await app.request('/api/v1/cards')).status).toBe(401);
    const cards = await app.request('/api/v1/cards', { headers: { Authorization: 'Bearer secret-tok' } });
    expect(cards.status).toBe(200);
    const cookie = cards.headers.get('set-cookie')?.split(';')[0];
    expect(cookie).toBeTruthy();
    const media = `/media/${'0'.repeat(64)}`;
    expect((await app.request(media, { headers: { Range: 'bytes=0-1' } })).status).toBe(401);
    expect((await app.request(media, { headers: { Cookie: cookie! } })).status).toBe(404);
    expect((await app.request('/api/v1/cards', { headers: { Cookie: cookie! } })).status).toBe(401);
    close();
  });

  it('reports whether the web UI should publish finished scopes by itself', async () => {
    for (const autoPublish of [undefined, true]) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-auto-'));
      const { app, close } = createApp({ dataDir: dir, autoPublish });
      const health = (await (await app.request('/api/v1/health')).json()) as { auto_publish: boolean };
      expect(health.auto_publish).toBe(Boolean(autoPublish));
      close();
    }
  });

  it('rejects malformed filters before batch operations and limits upload bodies', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-input-'));
    const { app, close } = createApp({ dataDir: dir, maxImageBytes: 16, maxVideoBytes: 32 });
    try {
      for (const route of ['batches/publish', 'batches/claim', 'prune']) {
        expect((await app.request(`/api/v1/${route}`, { method: 'POST', body: '{' })).status).toBe(400);
      }
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(70000)], { type: 'image/png' }), 'large.png');
      expect((await app.request('/api/v1/media', { method: 'POST', body: form })).status).toBe(413);
    } finally { close(); }
  });

  it('serves video with HTTP 206 Partial Content for iOS Safari Range probes and 416 on invalid range (Review Focus #2)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-range-'));
    const { app, close } = createApp({ dataDir: dir });

    const videoBytes = Buffer.from('0123456789abcdef'.repeat(4));
    const form = new FormData();
    form.append('file', new Blob([videoBytes], { type: 'video/mp4' }), 'demo.mp4');
    const up = await app.request('/api/v1/media', { method: 'POST', body: form });
    expect(up.status).toBe(201);
    const { hash } = (await up.json()) as { hash: string };

    const probe = await app.request(`/media/${hash}`, { headers: { Range: 'bytes=0-1' } });
    expect(probe.status).toBe(206);
    expect(probe.headers.get('cache-control')).toBe('private, no-store');
    expect(probe.headers.get('accept-ranges')).toBe('bytes');
    expect(probe.headers.get('content-range')).toBe('bytes 0-1/64');
    expect(Buffer.from(await probe.arrayBuffer()).toString()).toBe('01');

    const tail = await app.request(`/media/${hash}`, { headers: { Range: 'bytes=60-' } });
    expect(tail.status).toBe(206);
    expect(tail.headers.get('content-range')).toBe('bytes 60-63/64');
    expect(Buffer.from(await tail.arrayBuffer()).toString()).toBe('cdef');

    const bad = await app.request(`/media/${hash}`, { headers: { Range: 'bytes=100-200' } });
    expect(bad.status).toBe(416);
    close();
  });

  it('runs full API roundtrip: push -> stage LIKE comment -> publish -> ready -> claim -> ack', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-e2e-'));
    const { app, close } = createApp({ dataDir: dir });

    const noImg = await app.request('/api/v1/cards', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project: 'demo', item_key: 'hero', revision: 'abc1234', title: 'トップ画面の余白' }),
    });
    expect(noImg.status).toBe(400);

    const form = new FormData();
    form.append('file', new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' }), 'hero.png');
    const mediaUp = (await (await app.request('/api/v1/media', {
      method: 'POST',
      body: form,
    })).json()) as { hash: string };

    const created = (await (await app.request('/api/v1/cards', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        project: 'demo', item_key: 'hero', revision: 'abc1234', title: 'トップ画面の余白',
        media: [{ kind: 'image', media_hash: mediaUp.hash, mime_type: 'image/png' }],
      }),
    })).json()) as { cards: Array<{ id: string }> };
    const cardId = created.cards[0].id;

    expect((await app.request(`/api/v1/cards/${cardId}/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'approved', use_as_reference: true, comment: '他もこの感じにして' }),
    })).status).toBe(200);

    expect((await app.request('/api/v1/batches/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project: 'demo' }),
    })).status).toBe(200);

    const claimRes = await app.request('/api/v1/batches/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project: 'demo' }),
    });
    expect(claimRes.status).toBe(200);
    const payload = (await claimRes.json()) as { batch_id: string; approved_items: Array<{ use_as_reference?: boolean }> };
    expect(payload.approved_items[0].use_as_reference).toBe(true);

    expect((await app.request(`/api/v1/batches/${payload.batch_id}/ack`, { method: 'POST' })).status).toBe(200);
    close();
  });
});
