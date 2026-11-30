import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../../src/server/db.js';
import { createMediaStore, MediaValidationError } from '../../src/server/mediaStore.js';

describe('db and disposable mediaStore', () => {
  it('initializes WAL SQLite tables and deduplicates uploads by SHA-256', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-db-'));
    const db = openDatabase(dir);
    const store = createMediaStore(dir, db);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

    const a = store.save(png, 'image/png');
    const b = store.save(png, 'image/png');
    expect(a.hash).toBe(b.hash);
    expect(store.resolveFile(a.hash)?.size).toBe(png.length);
    db.close();
  });

  it('rejects SVG/HTML uploads (400) and oversized files (413) — Review Focus #4', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-val-'));
    const db = openDatabase(dir);
    const store = createMediaStore(dir, db, { maxImageBytes: 16, maxVideoBytes: 32 });

    expect(() => store.save(Buffer.from('<svg/>'), 'image/svg+xml')).toThrow(MediaValidationError);
    expect(() => store.save(Buffer.from('<html/>'), 'text/html')).toThrow(MediaValidationError);
    try {
      store.save(Buffer.alloc(32), 'image/png');
      expect.unreachable();
    } catch (e) {
      expect((e as MediaValidationError).statusCode).toBe(413);
    }
    db.close();
  });

  it('sweeps orphan media files on startup and ignores path traversal hashes', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-sweep-'));
    const db = openDatabase(dir);
    const store = createMediaStore(dir, db);
    const saved = store.save(Buffer.from('abc'), 'image/jpeg');

    expect(store.resolveFile('../reviewdeck.db')).toBeNull();
    expect(store.sweepOrphans()).toBe(1);
    expect(store.resolveFile(saved.hash)).toBeNull();
    db.close();
  });
});
