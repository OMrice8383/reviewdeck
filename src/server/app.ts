import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { getSignedCookie, setSignedCookie } from 'hono/cookie';
import path from 'node:path';
import { Readable } from 'node:stream';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cardText, decisionInput, directorPolicy, DirectorUnavailable } from './directorPolicy.js';
import { openDatabase } from './db.js';
import { createMediaStore, DEFAULT_MAX_IMAGE_BYTES, DEFAULT_MAX_VIDEO_BYTES, MediaValidationError } from './mediaStore.js';
import { CardValidationError, createCardService } from './cardService.js';
import { createReviewService, ReviewError } from './reviewService.js';
import { BatchError, createBatchService } from './batchService.js';
import { DEFAULT_REASON_CODES, type CreateCardInput, type ReviewInput } from '../shared/types.js';

export interface CreateAppOptions {
  dataDir: string;
  token?: string;
  webDistDir?: string;
  staleMinutes?: number;
  pruneDays?: number;
  maxImageBytes?: number;
  maxVideoBytes?: number;
  /** Tell the web UI to publish a scope by itself once none of its cards are left unreviewed. */
  autoPublish?: boolean;
}

const STATIC_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

function parseRangeHeader(
  header: string,
  totalSize: number,
): { start: number; end: number } | 'invalid' {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return 'invalid';
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return 'invalid';

  let start: number;
  let end: number;
  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0) return 'invalid';
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd ? Number(rawEnd) : totalSize - 1;
  }

  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    start >= totalSize ||
    end < start
  ) {
    return 'invalid';
  }
  return { start, end: Math.min(end, totalSize - 1) };
}

function parseOptionalInt(raw: string | undefined): number | undefined {
  if (raw === undefined || raw === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.trunc(n) : undefined;
}

export function createApp(opts: CreateAppOptions) {
  const policy = directorPolicy();
  const db = openDatabase(opts.dataDir);
  const mediaStore = createMediaStore(opts.dataDir, db, {
    maxImageBytes: opts.maxImageBytes,
    maxVideoBytes: opts.maxVideoBytes,
  });
  const cardService = createCardService(db, mediaStore);
  const reviewService = createReviewService(db, mediaStore);
  // Throw before any writes, then call Orchard outside the SQLite transaction.
  class QuestionHandoff extends Error {
    constructor(readonly repo: string, readonly issue: unknown, readonly question: string) { super('Question handoff'); }
  }
  const batchService = createBatchService(db, (project, meta, question) => {
    const repo = policy.repository(project);
    if (!repo) return;
    if (meta.repo && meta.repo.toLowerCase() !== repo.toLowerCase()) throw new CardValidationError('Repository mismatch');
    throw new QuestionHandoff(repo, meta.issue_number, question);
  });

  // Startup disposable-storage housekeeping
  mediaStore.sweepOrphans();
  batchService.pruneOldRecords(opts.pruneDays ?? 7);

  const app = new Hono();
  const token = opts.token?.trim() || undefined;
  const mediaKey = randomBytes(32).toString('hex');
  const mediaCookie = 'reviewdeck_media';

  app.onError((err, c) => {
    if (err instanceof DirectorUnavailable) return c.json({ error: 'Director request not confirmed' }, 503);
    if (
      err instanceof MediaValidationError ||
      err instanceof CardValidationError ||
      err instanceof ReviewError ||
      err instanceof BatchError
    ) {
      return c.json({ error: err.statusCode === 404 ? 'Not found' : err.message }, err.statusCode);
    }
    return c.json({ error: 'Internal server error' }, 500);
  });

  // Optional Bearer auth for /api/v1/* (excluding /api/v1/health)
  app.use('/api/v1/*', async (c, next) => {
    if (!token || c.req.path === '/api/v1/health') {
      return next();
    }
    const auth = c.req.header('authorization') ?? '';
    if (auth !== `Bearer ${token}`) {
      return c.json({ error: 'Unauthorized' }, 401);
    }
    return next();
  });

  app.get('/api/v1/health', (c) =>
    c.json({
      ok: true,
      version: '0.1.0',
      auth_required: Boolean(token),
      auto_publish: Boolean(opts.autoPublish),
      reason_codes: DEFAULT_REASON_CODES,
    }),
  );

  app.use('/api/v1/media', bodyLimit({
    maxSize: Math.max(opts.maxImageBytes ?? DEFAULT_MAX_IMAGE_BYTES, opts.maxVideoBytes ?? DEFAULT_MAX_VIDEO_BYTES) + 65536,
    onError: (c) => c.json({ error: 'Upload too large' }, 413),
  }));
  app.post('/api/v1/media', async (c) => {
    const form = await c.req.formData();
    const file = form.get('file');
    if (!(file instanceof Blob)) {
      return c.json({ error: 'Missing multipart field "file"' }, 400);
    }
    const buf = Buffer.from(await file.arrayBuffer());
    const mime = file.type || 'application/octet-stream';
    const saved = mediaStore.save(buf, mime);
    return c.json(saved, 201);
  });

  app.post('/api/v1/director/personal-card', async (c) => {
    const notFound = () => c.json({ error: 'Not found' }, 404);
    if (!token) return notFound(); // Unlike legacy routes, authenticated requests only.
    const body = await c.req.json().catch(() => null);
    if (!body || Object.keys(body).length !== 1) return notFound();
    const card = await policy.proof(body.request_id);
    if (!card) return notFound();
    const [previous] = cardService.listCards({ project: card.project, scope_key: card.scope_key });
    if (previous && (previous.item_key !== card.item_key || previous.revision !== card.revision || JSON.stringify(previous.meta) !== JSON.stringify(card.meta))) return notFound();
    const cardId = previous?.id ?? cardService.createCards([card]).cards[0].id;
    return c.json({ ok: true, request_id: body.request_id, card_id: cardId }, previous ? 200 : 201);
  });

  app.post('/api/v1/cards', async (c) => {
    const body = (await c.req.json()) as
      | CreateCardInput
      | CreateCardInput[]
      | { cards: CreateCardInput[]; force?: boolean };
    const force =
      c.req.query('force') === 'true' ||
      (!Array.isArray(body) && 'force' in body && Boolean(body.force));
    const list = Array.isArray(body)
      ? body
      : 'cards' in body && Array.isArray(body.cards)
        ? body.cards
        : [body as CreateCardInput];

    for (const card of list) {
      const repo = policy.repository(card.project);
      if (repo && card.scope_key?.trim().startsWith('director:')) return c.json({ error: 'Reserved scope' }, 400);
      if (!repo || !decisionInput(card)) continue;
      if (list.length !== 1) return c.json({ error: 'Submit director requests individually' }, 409);
      if (card.meta?.repo && card.meta.repo.toLowerCase() !== repo.toLowerCase()) return c.json({ error: 'Repository mismatch' }, 400);
      const receipt = await policy.request(repo, card.meta?.issue_number, cardText(card));
      return c.json({ cards: [], director_request: receipt }, 202);
    }
    const result = cardService.createCards(list, { force });
    return c.json(result, 201);
  });

  app.get('/api/v1/cards', async (c) => {
    if (token) {
      // Native image/video requests cannot attach the API Authorization header.
      const maxAge = 8 * 3600;
      await setSignedCookie(c, mediaCookie, String(Date.now() + maxAge * 1000), mediaKey, {
        path: '/media/', httpOnly: true, secure: true, sameSite: 'Strict', maxAge,
      });
      c.header('Cache-Control', 'private, no-store');
    }
    const cards = cardService.listCards({
      project: c.req.query('project') || undefined,
      scope_key: c.req.query('scope_key') || undefined,
      status: (c.req.query('status') as never) || undefined,
      pr: parseOptionalInt(c.req.query('pr')),
      assignee: c.req.query('assignee') || undefined,
    });
    return c.json({ cards });
  });

  app.get('/api/v1/cards/:id', (c) => {
    const card = cardService.getCard(c.req.param('id'));
    if (!card) return c.json({ error: 'Card not found' }, 404);
    return c.json({ card });
  });

  app.get('/api/v1/scopes', (c) => c.json({ scopes: cardService.listScopes() }));

  app.post('/api/v1/cards/:id/review', async (c) => {
    const body = (await c.req.json()) as ReviewInput;
    const review = reviewService.stageReview(c.req.param('id'), body);
    return c.json({ review });
  });

  app.post('/api/v1/cards/:id/defer', (c) => {
    const res = reviewService.deferCard(c.req.param('id'));
    return c.json(res);
  });

  app.delete('/api/v1/cards/:id/review', (c) => {
    const res = reviewService.undoReview(c.req.param('id'));
    return c.json(res);
  });

  // These mutations accept an explicit empty object, but never treat invalid input as all scopes.
  for (const route of ['/api/v1/batches/publish', '/api/v1/batches/claim', '/api/v1/prune']) {
    app.use(route, async (c, next) => {
      if (c.req.method === 'POST') {
        const input = await c.req.json().catch(() => null);
        if (!input || typeof input !== 'object' || Array.isArray(input)) return c.json({ error: 'Expected a JSON object' }, 400);
      }
      await next();
    });
  }

  app.post('/api/v1/batches/publish', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      project?: string;
      scope_key?: string;
    };
    const res = reviewService.publishScope(body);
    return c.json(res);
  });

  app.get('/api/v1/batches/ready', (c) => {
    const batches = batchService.listReady({
      project: c.req.query('project') || undefined,
      scope_key: c.req.query('scope_key') || undefined,
      pr: parseOptionalInt(c.req.query('pr')),
      assignee: c.req.query('assignee') ?? undefined,
      only_rejected: c.req.query('only_rejected') === 'true',
    });
    return c.json({ count: batches.length, batches });
  });

  app.post('/api/v1/batches/claim', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      project?: string;
      scope_key?: string;
      pr?: number;
      assignee?: string;
      only_rejected?: boolean;
      all?: boolean;
      claimed_by?: string;
    };
    const claimed = batchService.claimBatches(body);
    if (!claimed) return c.json({ error: 'No ready batches matching filter' }, 404);
    return c.json(claimed);
  });

  app.get('/api/v1/batches', (c) => {
    const batches = batchService.exportBatches({
      project: c.req.query('project') || undefined,
      scope_key: c.req.query('scope_key') || undefined,
      pr: parseOptionalInt(c.req.query('pr')),
      assignee: c.req.query('assignee') ?? undefined,
      batch_id: c.req.query('batch_id') || undefined,
      only_rejected: c.req.query('only_rejected') === 'true',
      include_staged: c.req.query('include_staged') === 'true',
      status: (c.req.query('status') as never) || undefined,
    });
    return c.json({ batches });
  });

  app.post('/api/v1/batches/:batchId/ack', (c) => {
    const batch = batchService.ackBatch(c.req.param('batchId'));
    return c.json({ batch });
  });

  app.get('/api/v1/batches/waiting', (c) => c.json({ batches: batchService.listWaiting() }));

  app.post('/api/v1/batches/:batchId/resume', async (c) => {
    const body = await c.req.json().catch(() => null);
    return c.json({ batch: batchService.resumeIssue(c.req.param('batchId'), body?.issue) });
  });

  app.post('/api/v1/batches/:batchId/release', async (c) => {
    const raw = await c.req.text();
    let body: { wait_for?: unknown } = {};
    if (raw) {
      try { body = JSON.parse(raw); } catch { return c.json({ error: 'Invalid release JSON' }, 400); }
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((key) => key !== 'wait_for')) {
        return c.json({ error: 'Invalid release options' }, 400);
      }
    }
    try {
      return c.json({ batch: batchService.releaseBatch(c.req.param('batchId'), body.wait_for) });
    } catch (err) {
      if (!(err instanceof QuestionHandoff)) throw err;
      const receipt = await policy.request(err.repo, err.issue, err.question);
      return c.json({ error: 'Director request recorded; batch remains claimed', request_id: receipt.request_id }, 409);
    }
  });

  app.get('/api/v1/status', (c) => {
    const staleMinutes = parseOptionalInt(c.req.query('stale_minutes')) ?? opts.staleMinutes ?? 60;
    return c.json(batchService.getStatus({ staleMinutes }));
  });

  app.get('/api/v1/verify', (c) => {
    const project = c.req.query('project');
    if (!project) return c.json({ error: 'Missing required query param "project"' }, 400);
    const result = batchService.verifyScope({
      project,
      scope_key: c.req.query('scope_key') || undefined,
      pr: parseOptionalInt(c.req.query('pr')),
      revision: c.req.query('revision') || undefined,
      strict_revision: c.req.query('strict_revision') === 'true',
    });
    return c.json(result);
  });

  app.post('/api/v1/prune', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { older_than_days?: number };
    const days = body.older_than_days ?? 7;
    const result = batchService.pruneOldRecords(days);
    const swept = mediaStore.sweepOrphans();
    return c.json({ ...result, swept_media: swept });
  });

  // Temporary media endpoint with full HTTP Range (206 / 416) for iOS Safari video playback
  app.get('/media/:hash', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    if (token && c.req.header('authorization') !== `Bearer ${token}`) {
      const expiry = await getSignedCookie(c, mediaKey, mediaCookie);
      if (!expiry || !(Number(expiry) > Date.now())) return c.json({ error: 'Unauthorized' }, 401);
    }
    const file = mediaStore.resolveFile(c.req.param('hash'));
    if (!file) return c.json({ error: 'Media not found' }, 404);

    const rangeHeader = c.req.header('range');
    const baseHeaders: Record<string, string> = {
      'Content-Type': file.mimeType,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    };

    if (rangeHeader) {
      const parsed = parseRangeHeader(rangeHeader, file.size);
      if (parsed === 'invalid') {
        return new Response(null, {
          status: 416,
          headers: { ...baseHeaders, 'Content-Range': `bytes */${file.size}` },
        });
      }
      const { start, end } = parsed;
      const chunkLen = end - start + 1;
      const stream = Readable.toWeb(fs.createReadStream(file.filePath, { start, end })) as ReadableStream;
      return new Response(stream, {
        status: 206,
        headers: {
          ...baseHeaders,
          'Content-Range': `bytes ${start}-${end}/${file.size}`,
          'Content-Length': String(chunkLen),
        },
      });
    }

    const stream = Readable.toWeb(fs.createReadStream(file.filePath)) as ReadableStream;
    return new Response(stream, {
      status: 200,
      headers: {
        ...baseHeaders,
        'Content-Length': String(file.size),
      },
    });
  });

  // Unknown /api/* routes return 404 JSON instead of SPA index.html
  app.all('/api/*', (c) => c.json({ error: 'Not Found' }, 404));

  // Static PWA assets + SPA fallback
  if (opts.webDistDir && fs.existsSync(opts.webDistDir)) {
    const rootDir = path.resolve(opts.webDistDir);
    const rootPrefix = rootDir.endsWith(path.sep) ? rootDir : `${rootDir}${path.sep}`;
    const indexHtmlPath = path.join(rootDir, 'index.html');

    app.get('*', (c) => {
      const reqPath = c.req.path === '/' ? '/index.html' : c.req.path;
      const safeRel = path.normalize(reqPath).replace(/^(\.\.(\/|\\|$))+/, '');
      const fullPath = path.resolve(rootDir, `.${path.sep}${safeRel}`);

      const target =
        (fullPath === rootDir || fullPath.startsWith(rootPrefix)) &&
        fs.existsSync(fullPath) &&
        fs.statSync(fullPath).isFile()
          ? fullPath
          : indexHtmlPath;

      if (!fs.existsSync(target)) return c.text('Not Found', 404);
      const ext = path.extname(target).toLowerCase();
      const cacheControl = reqPath.startsWith('/assets/')
        ? 'public, max-age=31536000, immutable'
        : 'no-cache';
      return new Response(fs.readFileSync(target), {
        status: 200,
        headers: {
          'Content-Type': STATIC_MIME[ext] ?? 'application/octet-stream',
          'Cache-Control': cacheControl,
        },
      });
    });
  }

  return {
    app,
    db,
    close: () => db.close(),
  };
}
