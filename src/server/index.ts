import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { createApp } from './app.js';

export interface StartServerOptions {
  port: number;
  host: string;
  dataDir: string;
  token?: string;
  webDistDir?: string;
  pruneDays?: number;
  autoPublish?: boolean;
}

export async function startServer(opts: StartServerOptions): Promise<{
  url: string;
  port: number;
  close: () => Promise<void>;
}> {
  const defaultWebDist = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../web',
  );
  const { app, close: closeDb } = createApp({
    dataDir: opts.dataDir,
    token: opts.token,
    webDistDir: opts.webDistDir ?? defaultWebDist,
    pruneDays: opts.pruneDays,
    autoPublish: opts.autoPublish,
  });

  return new Promise((resolve) => {
    const server = serve(
      {
        fetch: app.fetch,
        port: opts.port,
        hostname: opts.host,
      },
      (info: AddressInfo) => {
        const displayHost = opts.host === '0.0.0.0' ? '127.0.0.1' : info.address;
        resolve({
          url: `http://${displayHost}:${info.port}`,
          port: info.port,
          close: () =>
            new Promise<void>((res, rej) => {
              server.close((err) => {
                closeDb();
                if (err) rej(err);
                else res();
              });
            }),
        });
      },
    );
  });
}
