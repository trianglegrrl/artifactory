import { createAdaptorServer } from '@hono/node-server';
import { mkdirSync } from 'node:fs';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createService } from '../core/service';
import { newId } from '../core/ids';
import { loadConfig, type Config } from '../http/config';
import { createContentApp } from '../http/content';
import { createGoogleClient } from '../http/google';
import { createManagementApp, type AppDeps } from '../http/management';
import { openNodeBlobs } from './blobs';
import { openNodeEngine } from './engine';
import { openNodeMetadata } from './metadata';

type Env = Record<string, string | undefined>;

export type RunningServer = { close(): Promise<void>; ports: { management: number; content: number } };

type NodeSettings = { config: Config; dataDir: string; host: string; port: number; contentPort: number };

const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations', import.meta.url));
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 8787;
const DEFAULT_CONTENT_PORT = 8788;

function parsePort(name: string, value: string | undefined, fallback: number): number {
  const text = value?.trim();
  if (!text) return fallback;
  const port = Number(text);
  if (!/^\d+$/.test(text) || port > 65535) throw new Error(`${name} must be a whole number from 0 to 65535.`);
  return port;
}

/** Reads every setting the Node server needs; one error lists every missing setting, DATA_DIR included. */
function readSettings(env: Env): NodeSettings {
  const dataDir = env.DATA_DIR?.trim();
  let config: Config | undefined;
  let configError: Error | undefined;
  try {
    config = loadConfig(env);
  } catch (err) {
    configError = err as Error;
  }
  if (!dataDir) {
    throw new Error(['Missing required setting: DATA_DIR.', configError?.message].filter(Boolean).join(' '));
  }
  if (!config) throw configError;
  return {
    config,
    dataDir,
    host: env.HOST?.trim() || DEFAULT_HOST,
    port: parsePort('PORT', env.PORT, DEFAULT_PORT),
    contentPort: parsePort('CONTENT_PORT', env.CONTENT_PORT, DEFAULT_CONTENT_PORT),
  };
}

function openDeps(settings: NodeSettings): AppDeps & { closeStores(): void } {
  const { config, dataDir } = settings;
  mkdirSync(join(dataDir, 'blobs'), { recursive: true });
  mkdirSync(join(dataDir, 'databases'), { recursive: true });
  const meta = openNodeMetadata(join(dataDir, 'metadata.sqlite'), MIGRATIONS_DIR);
  const now = () => new Date();
  const service = createService({
    meta, blobs: openNodeBlobs(join(dataDir, 'blobs')), engine: openNodeEngine(join(dataDir, 'databases')),
    now, newId, contentUrl: config.contentUrl,
  });
  const google = config.authMode === 'google' ? createGoogleClient(config) : undefined;
  return { service, meta, config, now, ...(google && { google }), closeStores: () => meta.close() };
}

type FetchApp = { fetch: (request: Request) => Response | Promise<Response> };

function listen(app: FetchApp, port: number, host: string): Promise<Server> {
  const server = createAdaptorServer({ fetch: app.fetch }) as Server;
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve(server);
    });
  });
}

function stop(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
    server.closeAllConnections();
  });
}

const portOf = (server: Server): number => {
  const address = server.address();
  return typeof address === 'object' && address !== null ? address.port : 0;
};

/** Starts the management app on PORT and the content app on CONTENT_PORT, both bound to HOST. */
export async function startNode(env: Env): Promise<RunningServer> {
  const settings = readSettings(env);
  const deps = openDeps(settings);
  const servers: Server[] = [];
  const close = async () => {
    await Promise.all(servers.map(stop));
    deps.closeStores();
  };
  try {
    servers.push(await listen(createManagementApp(deps), settings.port, settings.host));
    servers.push(await listen(createContentApp(deps), settings.contentPort, settings.host));
  } catch (err) {
    await close();
    throw err;
  }
  const [management, content] = servers as [Server, Server];
  return { close, ports: { management: portOf(management), content: portOf(content) } };
}

async function main(): Promise<void> {
  let running: RunningServer;
  try {
    running = await startNode(process.env);
  } catch (err) {
    console.error(`Artifactory did not start: ${(err as Error).message}`);
    process.exit(1);
  }
  const host = process.env.HOST?.trim() || DEFAULT_HOST;
  console.log(`Management app listening on http://${host}:${running.ports.management}`);
  console.log(`Content app listening on http://${host}:${running.ports.content}`);
  const shutdown = () => {
    running.close().then(() => process.exit(0), (err: Error) => {
      console.error(`Artifactory did not shut down cleanly: ${err.message}`);
      process.exit(1);
    });
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
