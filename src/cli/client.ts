import fs from 'node:fs';
import path from 'node:path';

const EXT_TO_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
};

export interface ApiClient {
  request<T>(method: string, route: string, body?: unknown): Promise<{ status: number; data: T }>;
  uploadMedia(filePath: string): Promise<{ hash: string; mime_type: string; url: string; size: number }>;
}

export function createClient(baseUrl: string, token?: string): ApiClient {
  const baseHeaders: Record<string, string> = token
    ? { Authorization: `Bearer ${token}` }
    : {};

  return {
    async request<T>(method: string, route: string, body?: unknown) {
      const headers: Record<string, string> = { ...baseHeaders };
      let payload: string | undefined;
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        payload = JSON.stringify(body);
      }
      const res = await fetch(`${baseUrl}${route}`, { method, headers, body: payload });
      const text = await res.text();
      const data = text ? (JSON.parse(text) as T) : ({} as T);
      return { status: res.status, data };
    },

    async uploadMedia(filePath: string) {
      const resolved = path.resolve(filePath);
      const buf = fs.readFileSync(resolved);
      const ext = path.extname(resolved).toLowerCase();
      const mime = EXT_TO_MIME[ext] ?? 'application/octet-stream';
      const form = new FormData();
      form.append('file', new Blob([buf], { type: mime }), path.basename(resolved));
      const res = await fetch(`${baseUrl}/api/v1/media`, {
        method: 'POST',
        headers: baseHeaders,
        body: form,
      });
      const data = (await res.json()) as {
        hash?: string;
        mime_type?: string;
        url?: string;
        size?: number;
        error?: string;
      };
      if (!res.ok || !data.hash) {
        throw new Error(data.error || `Media upload failed (${res.status})`);
      }
      return {
        hash: data.hash,
        mime_type: data.mime_type ?? mime,
        url: data.url ?? `/media/${data.hash}`,
        size: data.size ?? buf.byteLength,
      };
    },
  };
}
