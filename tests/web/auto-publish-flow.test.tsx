// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../../src/server/app.js';
import { openDatabase } from '../../src/server/db.js';
import { createMediaStore } from '../../src/server/mediaStore.js';
import { App } from '../../web/src/App.js';

// Runs the real web UI against the real server in-process: fetch() is routed to the Hono app.
let service: ReturnType<typeof createApp>;
let dir: string;

async function call(method: string, url: string, body?: unknown) {
  const res = await service.app.request(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return res.json() as Promise<any>;
}

function start(opts: { autoPublish?: boolean } = {}) {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-appflow-'));
  service = createApp({ dataDir: dir, ...opts });
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
    service.app.request(new URL(String(input), 'http://localhost').pathname + new URL(String(input), 'http://localhost').search, init));
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

async function pushCards(n: number, scope = 1) {
  // jsdom replaces Blob/FormData, so store the image directly instead of uploading it.
  const db = openDatabase(dir);
  const media = createMediaStore(dir, db).save(PNG, 'image/png');
  db.close();
  const cards = Array.from({ length: n }, (_, i) => ({
    project: 'demo', item_key: `k${scope}-${i}`, revision: 'abc1234', title: `カード${i + 1}`, meta: { pr_number: scope, assignee: 'pm' },
    media: [{ kind: 'image', media_hash: media.hash, mime_type: 'image/png' }],
  }));
  const res = await call('POST', '/api/v1/cards', { cards });
  if (!res.cards?.length) throw new Error(JSON.stringify(res));
}

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

beforeEach(() => vi.useRealTimers());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  service.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('web UI against the real server', () => {
  it('with auto publish, the last decision of a scope is sent after the delay without pressing anything', async () => {
    start({ autoPublish: true });
    await pushCards(2);
    render(<App />);
    await screen.findByRole('heading', { name: 'カード1' });
    expect(screen.queryByRole('button', { name: '確定してAIへ返す' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /LIKE/ }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'カード1' })).toBeNull());
    await flush();
    expect(screen.queryByRole('button', { name: '取り消す' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /LIKE/ }));
    await screen.findByRole('button', { name: '取り消す' }, { timeout: 2000 });
    expect((await call('GET', '/api/v1/batches/ready')).batches).toHaveLength(0);
    await waitFor(async () => expect((await call('GET', '/api/v1/batches/ready')).batches).toHaveLength(1), { timeout: 7000 });
    expect(screen.queryByRole('button', { name: '取り消す' })).toBeNull();
  }, 10000);

  it('取り消す brings the last card of the scope back instead of sending', async () => {
    start({ autoPublish: true });
    await pushCards(1);
    render(<App />);
    await screen.findByRole('heading', { name: 'カード1' });
    fireEvent.click(screen.getByRole('button', { name: /LIKE/ }));
    fireEvent.click(await screen.findByRole('button', { name: '取り消す' }, { timeout: 2000 }));
    await screen.findByRole('heading', { name: 'カード1' });
    const { cards } = await call('GET', '/api/v1/cards?status=active');
    expect(cards.map((c: { status: string }) => c.status)).toEqual(['pending']);
    expect((await call('GET', '/api/v1/batches/ready')).batches).toHaveLength(0);
  });
});
