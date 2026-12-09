import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

const MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
};

const EXT_TO_MIME: Record<string, string> = Object.fromEntries(
  Object.entries(MIME_TO_EXT).map(([mime, ext]) => [ext, mime]),
);

const HASH_RE = /^[a-f0-9]{64}$/;
export const DEFAULT_MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const DEFAULT_MAX_VIDEO_BYTES = 100 * 1024 * 1024;

export class MediaValidationError extends Error {
  readonly statusCode: 400 | 413;

  constructor(message: string, statusCode: 400 | 413) {
    super(message);
    this.name = 'MediaValidationError';
    this.statusCode = statusCode;
  }
}

export interface MediaStoreLimits {
  maxImageBytes?: number;
  maxVideoBytes?: number;
}

export interface SavedMedia {
  hash: string;
  ext: string;
  mime_type: string;
  size: number;
  url: string;
}

export interface ResolvedMediaFile {
  filePath: string;
  mimeType: string;
  size: number;
}

export interface MediaStore {
  save(buffer: Buffer, mimeType: string): SavedMedia;
  resolveFile(hash: string): ResolvedMediaFile | null;
  detachCardMedia(cardId: string): string[];
  purgeUnreferenced(hashes?: string[]): number;
  sweepOrphans(): number;
}

export function createMediaStore(
  dataDir: string,
  db: DatabaseSync,
  limits: MediaStoreLimits = {},
): MediaStore {
  const mediaDir = path.join(dataDir, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  const maxImageBytes = limits.maxImageBytes ?? DEFAULT_MAX_IMAGE_BYTES;
  const maxVideoBytes = limits.maxVideoBytes ?? DEFAULT_MAX_VIDEO_BYTES;

  const isReferencedStmt = db.prepare(
    `SELECT 1 FROM card_media WHERE media_hash = ? OR before_media_hash = ? LIMIT 1`,
  );
  const selectCardMediaHashesStmt = db.prepare(
    `SELECT media_hash, before_media_hash FROM card_media WHERE card_id = ?`,
  );
  const deleteCardMediaStmt = db.prepare(`DELETE FROM card_media WHERE card_id = ?`);

  function findFileByHash(hash: string): { filePath: string; ext: string } | null {
    if (!HASH_RE.test(hash)) return null;
    for (const ext of Object.values(MIME_TO_EXT)) {
      const candidate = path.join(mediaDir, `${hash}.${ext}`);
      if (fs.existsSync(candidate)) {
        return { filePath: candidate, ext };
      }
    }
    return null;
  }

  return {
    save(buffer: Buffer, rawMimeType: string): SavedMedia {
      const mimeType = rawMimeType.split(';')[0].trim().toLowerCase();
      const ext = MIME_TO_EXT[mimeType];
      if (!ext) {
        throw new MediaValidationError(`Unsupported media type: ${rawMimeType}`, 400);
      }
      const isVideo = mimeType.startsWith('video/');
      const limit = isVideo ? maxVideoBytes : maxImageBytes;
      if (buffer.byteLength === 0) {
        throw new MediaValidationError('Empty media upload', 400);
      }
      if (buffer.byteLength > limit) {
        throw new MediaValidationError(
          `File size ${buffer.byteLength} exceeds limit of ${limit} bytes`,
          413,
        );
      }

      const hash = crypto.createHash('sha256').update(buffer).digest('hex');
      const target = path.join(mediaDir, `${hash}.${ext}`);
      if (!fs.existsSync(target)) {
        fs.writeFileSync(target, buffer);
      }

      return {
        hash,
        ext,
        mime_type: mimeType,
        size: buffer.byteLength,
        url: `/media/${hash}`,
      };
    },

    resolveFile(hash: string): ResolvedMediaFile | null {
      const found = findFileByHash(hash);
      if (!found) return null;
      const stat = fs.statSync(found.filePath);
      return {
        filePath: found.filePath,
        mimeType: EXT_TO_MIME[found.ext] ?? 'application/octet-stream',
        size: stat.size,
      };
    },

    detachCardMedia(cardId: string): string[] {
      const rows = selectCardMediaHashesStmt.all(cardId) as Array<{
        media_hash: string;
        before_media_hash: string | null;
      }>;
      if (rows.length === 0) return [];
      const hashes: string[] = [];
      for (const r of rows) {
        hashes.push(r.media_hash);
        if (r.before_media_hash) hashes.push(r.before_media_hash);
      }
      deleteCardMediaStmt.run(cardId);
      return hashes;
    },

    purgeUnreferenced(hashes?: string[]): number {
      const targets = hashes
        ? [...new Set(hashes.filter((h) => HASH_RE.test(h)))]
        : fs
            .readdirSync(mediaDir)
            .map((name) => name.split('.')[0])
            .filter((h) => HASH_RE.test(h));

      let deleted = 0;
      for (const hash of targets) {
        const ref = isReferencedStmt.get(hash, hash);
        if (ref) continue;
        const found = findFileByHash(hash);
        if (found) {
          fs.rmSync(found.filePath, { force: true });
          deleted++;
        }
      }
      return deleted;
    },

    sweepOrphans(): number {
      return this.purgeUnreferenced();
    },
  };
}
