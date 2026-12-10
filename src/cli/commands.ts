import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { startServer } from '../server/index.js';
import { loadConfig, resolveConnection, saveConfig } from './config.js';
import { createClient } from './client.js';
import type { CardMediaInput, CreateCardInput, VerifyResult } from '../shared/types.js';

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  configPath?: string;
}

interface ManifestCard extends Omit<CreateCardInput, 'media'> {
  media?: Array<
    | CardMediaInput
    | { kind: 'image' | 'video'; file: string; label?: string }
    | { kind: 'compare'; before: string; after: string; label?: string }
  >;
}

const HELP_TEXT = `reviewdeck - Mobile-first Tinder-style visual review tool for AI workflows

Usage:
  reviewdeck serve [--port 4321] [--host 127.0.0.1] [--data-dir ./data] [--token <tok>] [--auto-publish]
  reviewdeck host add <name> <url> [--token <tok>]
  reviewdeck host use <name>
  reviewdeck host list
  reviewdeck push --manifest <file.json> [--force]
  reviewdeck push --project <p> --item <key> --revision <sha> --title <t> [options]
  reviewdeck check [--project <p>] [--pr <n>] [--scope <k>] [--assignee <a>] [--only-rejected]
  reviewdeck export [--project <p>] [--pr <n>] [--scope <k>] [--assignee <a>] [--claim] [--all] [--only-rejected] [--include-staged] [--batch <id>]
  reviewdeck ack --batch <id>
  reviewdeck release --batch <id> [--wait-question <question> | --wait-issue <owner/repo#number>]
  reviewdeck status [--stale-claims] [--stale-minutes 60]
  reviewdeck verify --project <p> [--pr <n>|--scope <k>] [--revision <sha>] [--strict-revision]
  reviewdeck prune [--older-than 7d]
`;

function parseDays(raw: string | undefined, fallback = 7): number {
  if (!raw) return fallback;
  const match = /^(\d+)d?$/i.exec(raw.trim());
  return match ? Number(match[1]) : fallback;
}

function buildQuery(params: Record<string, string | number | boolean | undefined>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '' && v !== false) qs.set(k, String(v));
  }
  const s = qs.toString();
  return s ? `?${s}` : '';
}

export async function runCli(
  argv: string[],
  io: CliIo = {
    stdout: (s) => process.stdout.write(s),
    stderr: (s) => process.stderr.write(s),
  },
): Promise<number> {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') {
    io.stdout(HELP_TEXT);
    return 0;
  }

  try {
    if (cmd === 'serve') {
      const { values } = parseArgs({
        args: rest,
        options: {
          port: { type: 'string', default: process.env.REVIEWDECK_PORT ?? '4321' },
          host: { type: 'string', default: process.env.REVIEWDECK_HOST ?? '127.0.0.1' },
          'data-dir': { type: 'string', default: process.env.REVIEWDECK_DATA_DIR ?? './data' },
          token: { type: 'string' },
          'prune-days': { type: 'string', default: process.env.REVIEWDECK_PRUNE_DAYS ?? '7' },
          'auto-publish': { type: 'boolean', default: ['1', 'true'].includes(process.env.REVIEWDECK_AUTO_PUBLISH ?? '') },
        },
      });
      const token = (values.token ?? process.env.REVIEWDECK_TOKEN)?.trim();
      if (!['127.0.0.1', '::1'].includes(values.host!) && !token) {
        io.stderr('A token is required when listening outside loopback.\n');
        return 2;
      }
      const srv = await startServer({
        port: Number(values.port),
        host: values.host!,
        dataDir: path.resolve(values['data-dir']!),
        token,
        pruneDays: Number(values['prune-days']),
        autoPublish: values['auto-publish'],
      });
      io.stdout(`ReviewDeck listening on ${srv.url} (data: ${path.resolve(values['data-dir']!)})\n`);
      const shutdown = async () => {
        await srv.close();
        process.exit(0);
      };
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
      await new Promise(() => {});
      return 0;
    }

    if (cmd === 'host') {
      const [sub, ...subArgs] = rest;
      const cfg = loadConfig(io.configPath);
      if (sub === 'add') {
        const { values, positionals } = parseArgs({
          args: subArgs,
          allowPositionals: true,
          options: { token: { type: 'string' } },
        });
        const [name, url] = positionals;
        if (!name || !url) {
          io.stderr('Usage: reviewdeck host add <name> <url> [--token <tok>]\n');
          return 2;
        }
        cfg.hosts[name] = { url: url.replace(/\/+$/, ''), token: values.token };
        if (!cfg.active) cfg.active = name;
        saveConfig(cfg, io.configPath);
        io.stdout(JSON.stringify({ ok: true, active: cfg.active, host: name, url: cfg.hosts[name].url }) + '\n');
        return 0;
      }
      if (sub === 'use') {
        const name = subArgs[0];
        if (!name || !cfg.hosts[name]) {
          io.stderr(`Unknown host profile: ${name ?? '(none)'}\n`);
          return 2;
        }
        cfg.active = name;
        saveConfig(cfg, io.configPath);
        io.stdout(JSON.stringify({ ok: true, active: name, url: cfg.hosts[name].url }) + '\n');
        return 0;
      }
      if (sub === 'list') {
        const hosts = Object.fromEntries(Object.entries(cfg.hosts).map(([name, { url }]) => [name, { url }]));
        io.stdout(JSON.stringify({ active: cfg.active, hosts }, null, 2) + '\n');
        return 0;
      }
      io.stderr('Usage: reviewdeck host <add|use|list>\n');
      return 2;
    }

    const { url, token } = resolveConnection({ configPath: io.configPath });
    const client = createClient(url, token);

    if (cmd === 'push') {
      const { values } = parseArgs({
        args: rest,
        options: {
          manifest: { type: 'string' },
          project: { type: 'string' },
          scope: { type: 'string' },
          pr: { type: 'string' },
          issue: { type: 'string' },
          branch: { type: 'string' },
          repo: { type: 'string' },
          assignee: { type: 'string' },
          item: { type: 'string' },
          revision: { type: 'string' },
          title: { type: 'string' },
          summary: { type: 'string' },
          check: { type: 'string', multiple: true },
          'preview-url': { type: 'string' },
          image: { type: 'string', multiple: true },
          video: { type: 'string', multiple: true },
          before: { type: 'string' },
          after: { type: 'string' },
          force: { type: 'boolean', default: false },
        },
      });

      const cardsToPush: CreateCardInput[] = [];

      if (values.manifest) {
        const manifestPath = path.resolve(values.manifest);
        const manifestDir = path.dirname(manifestPath);
        const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as
          | ManifestCard[]
          | { cards: ManifestCard[] };
        const items = Array.isArray(raw) ? raw : raw.cards;

        for (const item of items) {
          const uploadedMedia: CardMediaInput[] = [];
          for (const m of item.media ?? []) {
            if ('media_hash' in m) {
              uploadedMedia.push(m);
            } else if (m.kind === 'compare') {
              const beforeUp = await client.uploadMedia(path.resolve(manifestDir, m.before));
              const afterUp = await client.uploadMedia(path.resolve(manifestDir, m.after));
              uploadedMedia.push({
                kind: 'compare',
                before_media_hash: beforeUp.hash,
                media_hash: afterUp.hash,
                mime_type: afterUp.mime_type,
                label: m.label,
              });
            } else {
              const up = await client.uploadMedia(path.resolve(manifestDir, m.file));
              uploadedMedia.push({
                kind: m.kind,
                media_hash: up.hash,
                mime_type: up.mime_type,
                label: m.label,
              });
            }
          }
          cardsToPush.push({
            ...item,
            meta: { source_host: os.hostname(), ...(item.meta ?? {}) },
            media: uploadedMedia,
          });
        }
      } else {
        if (!values.project || !values.item || !values.revision || !values.title) {
          io.stderr('push requires --manifest OR (--project, --item, --revision, --title)\n');
          return 2;
        }
        const media: CardMediaInput[] = [];
        if (values.before && values.after) {
          const b = await client.uploadMedia(values.before);
          const a = await client.uploadMedia(values.after);
          media.push({
            kind: 'compare',
            before_media_hash: b.hash,
            media_hash: a.hash,
            mime_type: a.mime_type,
            label: '修正前後比較',
          });
        }
        for (const img of values.image ?? []) {
          const up = await client.uploadMedia(img);
          media.push({ kind: 'image', media_hash: up.hash, mime_type: up.mime_type });
        }
        for (const vid of values.video ?? []) {
          const up = await client.uploadMedia(vid);
          media.push({ kind: 'video', media_hash: up.hash, mime_type: up.mime_type });
        }

        cardsToPush.push({
          project: values.project,
          scope_key: values.scope,
          item_key: values.item,
          revision: values.revision,
          title: values.title,
          plain_summary: values.summary,
          checklist: values.check,
          preview_url: values['preview-url'],
          meta: {
            repo: values.repo,
            pr_number: values.pr ? Number(values.pr) : undefined,
            issue_number: values.issue ? Number(values.issue) : undefined,
            branch: values.branch,
            assignee: values.assignee,
            source_host: os.hostname(),
          },
          media,
        });
      }

      const res = await client.request<{
        cards?: unknown[];
        warnings?: Array<{ item_key: string; messages: string[] }>;
        error?: string;
      }>('POST', '/api/v1/cards', { cards: cardsToPush, force: values.force });

      if (res.status >= 400) {
        io.stderr(`${res.data.error ?? `HTTP ${res.status}`}\n`);
        return 1;
      }
      for (const w of res.data.warnings ?? []) {
        io.stderr(`warning [${w.item_key}]: ${w.messages.join('; ')}\n`);
      }
      io.stdout(JSON.stringify({ url, ...res.data }) + '\n');
      return 0;
    }

    if (cmd === 'check') {
      const { values } = parseArgs({
        args: rest,
        options: {
          project: { type: 'string' },
          scope: { type: 'string' },
          pr: { type: 'string' },
          assignee: { type: 'string' },
          'only-rejected': { type: 'boolean', default: false },
        },
      });
      const qs = buildQuery({
        project: values.project,
        scope_key: values.scope,
        pr: values.pr,
        assignee: values.assignee,
        only_rejected: values['only-rejected'],
      });
      const res = await client.request<{ count: number; batches: unknown[] }>(
        'GET',
        `/api/v1/batches/ready${qs}`,
      );
      if (res.status >= 400 || res.data.count === 0) return 1;
      io.stdout(JSON.stringify(res.data) + '\n');
      return 0;
    }

    if (cmd === 'export') {
      const { values } = parseArgs({
        args: rest,
        options: {
          project: { type: 'string' },
          scope: { type: 'string' },
          pr: { type: 'string' },
          assignee: { type: 'string' },
          batch: { type: 'string' },
          claim: { type: 'boolean', default: false },
          'claimed-by': { type: 'string' },
          all: { type: 'boolean', default: false },
          'only-rejected': { type: 'boolean', default: false },
          'include-staged': { type: 'boolean', default: false },
          status: { type: 'string' },
        },
      });

      if (values.claim) {
        const res = await client.request<Record<string, unknown>>('POST', '/api/v1/batches/claim', {
          batch_id: values.batch,
          project: values.project,
          scope_key: values.scope,
          pr: values.pr ? Number(values.pr) : undefined,
          assignee: values.assignee,
          only_rejected: values['only-rejected'],
          all: values.all,
          claimed_by: values['claimed-by'] ?? os.hostname(),
        });
        if (res.status >= 400) {
          io.stderr(`${res.data.error ?? `HTTP ${res.status}`}\n`);
          return 1;
        }
        io.stdout(JSON.stringify(res.data, null, 2) + '\n');
        return 0;
      }

      const qs = buildQuery({
        project: values.project,
        scope_key: values.scope,
        pr: values.pr,
        assignee: values.assignee,
        batch_id: values.batch,
        only_rejected: values['only-rejected'],
        include_staged: values['include-staged'],
        status: values.status,
      });
      const res = await client.request<{ batches: unknown[] }>('GET', `/api/v1/batches${qs}`);
      if (res.status >= 400) return 1;
      io.stdout(JSON.stringify(res.data, null, 2) + '\n');
      return 0;
    }

    if (cmd === 'ack' || cmd === 'release') {
      const { values } = parseArgs({
        args: rest,
        options: {
          batch: { type: 'string' },
          'wait-question': { type: 'string' },
          'wait-issue': { type: 'string' },
        },
      });
      if (!values.batch) {
        io.stderr(`Usage: reviewdeck ${cmd} --batch <batch_id>\n`);
        return 2;
      }
      const question = values['wait-question'];
      const issue = values['wait-issue'];
      if ((question !== undefined && issue !== undefined) ||
          (cmd === 'ack' && (question !== undefined || issue !== undefined))) {
        io.stderr('Specify at most one wait condition, with release only.\n');
        return 2;
      }
      const waitFor = question !== undefined ? { question } : issue !== undefined ? { issue } : undefined;
      const res = await client.request<Record<string, unknown>>(
        'POST',
        `/api/v1/batches/${encodeURIComponent(values.batch)}/${cmd}`,
        waitFor ? { wait_for: waitFor } : undefined,
      );
      if (res.status >= 400) {
        io.stderr(`${res.data.error ?? `HTTP ${res.status}`}\n`);
        return 1;
      }
      io.stdout(JSON.stringify(res.data) + '\n');
      return 0;
    }

    if (cmd === 'status') {
      const { values } = parseArgs({
        args: rest,
        options: {
          'stale-claims': { type: 'boolean', default: false },
          'stale-minutes': { type: 'string', default: '60' },
        },
      });
      const res = await client.request<{ ready: number; claimed: number; stale_claims: unknown[] }>(
        'GET',
        `/api/v1/status?stale_minutes=${encodeURIComponent(values['stale-minutes']!)}`,
      );
      if (res.status >= 400) return 1;
      if (values['stale-claims']) {
        io.stdout(JSON.stringify({ stale_claims: res.data.stale_claims }, null, 2) + '\n');
        return res.data.stale_claims.length > 0 ? 0 : 1;
      }
      io.stdout(JSON.stringify(res.data, null, 2) + '\n');
      return 0;
    }

    if (cmd === 'verify') {
      const { values } = parseArgs({
        args: rest,
        options: {
          project: { type: 'string' },
          scope: { type: 'string' },
          pr: { type: 'string' },
          revision: { type: 'string' },
          'strict-revision': { type: 'boolean', default: false },
        },
      });
      if (!values.project) {
        io.stderr('Usage: reviewdeck verify --project <p> [--pr <n>|--scope <k>] [--revision <sha>] [--strict-revision]\n');
        return 2;
      }
      if (values['strict-revision'] && !values.revision) {
        io.stderr('verify --strict-revision requires --revision <sha>\n');
        return 2;
      }
      const qs = buildQuery({
        project: values.project,
        scope_key: values.scope,
        pr: values.pr,
        revision: values.revision,
        strict_revision: values['strict-revision'],
      });
      const res = await client.request<VerifyResult>('GET', `/api/v1/verify${qs}`);
      if (res.status >= 400) return 1;
      io.stdout(JSON.stringify(res.data, null, 2) + '\n');
      return res.data.passed ? 0 : 1;
    }

    if (cmd === 'prune') {
      const { values } = parseArgs({
        args: rest,
        options: { 'older-than': { type: 'string', default: '7d' } },
      });
      const res = await client.request<Record<string, unknown>>('POST', '/api/v1/prune', {
        older_than_days: parseDays(values['older-than'], 7),
      });
      if (res.status >= 400) return 1;
      io.stdout(JSON.stringify(res.data) + '\n');
      return 0;
    }

    io.stderr(`Unknown command: ${cmd}\n${HELP_TEXT}`);
    return 2;
  } catch (err) {
    io.stderr(`${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}
