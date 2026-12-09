import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../../src/server/index.js';
import { runCli } from '../../src/cli/commands.js';

import { resolveConnection } from '../../src/cli/config.js';

describe('reviewdeck CLI', () => {
  it('keeps the saved token on its configured origin', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-profile-'));
    const configPath = path.join(dir, 'config.json');
    vi.stubEnv('REVIEWDECK_TOKEN', '');
    try {
      fs.writeFileSync(configPath, JSON.stringify({ active: 'one', hosts: { one: { url: 'https://one.invalid', token: 'fixture-only' } } }));
      expect(resolveConnection({ configPath, url: 'https://one.invalid/' }).token).toBe('fixture-only');
      expect(resolveConnection({ configPath, url: 'https://two.invalid' }).token).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  it('switches host profiles, pushes card with image, checks exit codes, claims export, acks, and verifies', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-cli-'));
    const cfgPath = path.join(dir, 'config.json');
    const imgPath = path.join(dir, 'shot.png');
    fs.writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]));
    const srv = await startServer({ port: 0, host: '127.0.0.1', dataDir: path.join(dir, 'data') });

    const exec = async (args: string[]) => {
      let out = '';
      let err = '';
      const code = await runCli(args, {
        configPath: cfgPath,
        stdout: (s) => { out += s; },
        stderr: (s) => { err += s; },
      });
      return { code, out, err };
    };

    expect((await exec(['host', 'add', 'main-server', srv.url])).code).toBe(0);
    expect((await exec(['host', 'use', 'main-server'])).code).toBe(0);

    expect((await exec(['host', 'add', 'secondary', 'https://example.invalid', '--token', 'fixture-only'])).code).toBe(0);
    const listed = await exec(['host', 'list']);
    expect(listed.code).toBe(0);
    expect(JSON.parse(listed.out).hosts.secondary).toEqual({ url: 'https://example.invalid' });
    expect(listed.out + listed.err).not.toContain('fixture-only');

    // Before review: check exits 1 (zero-token precheck skip)
    expect((await exec(['check', '--project', 'demo-app'])).code).toBe(1);

    const push = await exec([
      'push', '--project', 'demo-app', '--pr', '42', '--item', 'btn', '--revision', 'abc1234',
      '--title', 'ボタン調整', '--summary', 'スマホで右端が切れないか見てください',
      '--image', imgPath, '--assignee', 'pm-demo',
    ]);
    expect(push.code).toBe(0);
    const pushed = JSON.parse(push.out) as { cards: Array<{ id: string }> };
    const cardId = pushed.cards[0].id;

    await fetch(`${srv.url}/api/v1/cards/${cardId}/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'approved', comment: 'いい感じ' }),
    });
    await fetch(`${srv.url}/api/v1/batches/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project: 'demo-app', scope_key: 'pr:42' }),
    });

    expect((await exec(['check', '--project', 'demo-app', '--assignee', 'pm-demo'])).code).toBe(0);
    expect((await exec(['check', '--project', 'demo-app', '--only-rejected'])).code).toBe(1);

    const exp = await exec(['export', '--project', 'demo-app', '--claim']);
    expect(exp.code).toBe(0);
    const batch = JSON.parse(exp.out) as { batch_id: string; approved_items: Array<{ comment?: string }> };
    expect(batch.approved_items[0].comment).toBe('いい感じ');

    expect((await exec(['release', '--batch', batch.batch_id, '--wait-issue', 'team/base#7'])).code).toBe(0);
    expect((await exec(['export', '--batch', batch.batch_id, '--claim'])).code).toBe(1);
    const resume = await fetch(`${srv.url}/api/v1/batches/${batch.batch_id}/resume`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ issue: 'team/base#7' }),
    });
    expect(resume.status).toBe(200);
    expect((await exec(['export', '--batch', batch.batch_id, '--claim'])).code).toBe(0);
    expect((await exec(['ack', '--batch', batch.batch_id])).code).toBe(0);
    expect((await exec(['verify', '--project', 'demo-app', '--pr', '42', '--revision', 'abc1234', '--strict-revision'])).code).toBe(0);

    await srv.close();
  });
});
