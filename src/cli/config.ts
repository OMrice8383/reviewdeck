import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface HostProfile {
  url: string;
  token?: string;
}

export interface CliConfig {
  active?: string;
  hosts: Record<string, HostProfile>;
}

export function defaultConfigPath(): string {
  return path.join(os.homedir(), '.config', 'reviewdeck', 'config.json');
}

export function loadConfig(configPath = defaultConfigPath()): CliConfig {
  if (!fs.existsSync(configPath)) {
    return { hosts: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Partial<CliConfig>;
    return { active: parsed.active, hosts: parsed.hosts ?? {} };
  } catch {
    return { hosts: {} };
  }
}

export function saveConfig(config: CliConfig, configPath = defaultConfigPath()): void {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n', 'utf8');
}

export function resolveConnection(opts: {
  url?: string;
  token?: string;
  configPath?: string;
} = {}): { url: string; token?: string } {
  const cfg = loadConfig(opts.configPath);
  const activeProfile = cfg.active ? cfg.hosts[cfg.active] : undefined;

  const url = (
    opts.url ||
    process.env.REVIEWDECK_URL ||
    activeProfile?.url ||
    'http://127.0.0.1:4321'
  ).replace(/\/+$/, '');

  const profileToken = activeProfile && new URL(activeProfile.url).origin === new URL(url).origin
    ? activeProfile.token : undefined;
  const token = opts.token || process.env.REVIEWDECK_TOKEN || profileToken;
  return { url, token };
}
