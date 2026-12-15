#!/usr/bin/env node
// Copies the shared skills into both plugins, and the Claude Code hook script into the Codex plugin, so
// each plugin directory is complete and installs straight from git. Commit the copies after running it.
import { copyFileSync, cpSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SHARED_SKILLS = join(ROOT, 'plugins', 'skills');
const PLUGINS = ['claude-code', 'codex'].map((name) => join(ROOT, 'plugins', name));
const HOOK_SOURCE = join(ROOT, 'plugins', 'claude-code', 'hooks', 'ensure-project.mjs');
const HOOK_COPY = join(ROOT, 'plugins', 'codex', 'hooks', 'ensure-project.mjs');

for (const plugin of PLUGINS) {
  const target = join(plugin, 'skills');
  rmSync(target, { recursive: true, force: true });
  cpSync(SHARED_SKILLS, target, { recursive: true });
  console.log(`Copied plugins/skills into ${target}`);
}

mkdirSync(dirname(HOOK_COPY), { recursive: true });
copyFileSync(HOOK_SOURCE, HOOK_COPY);
console.log(`Copied ensure-project.mjs into ${HOOK_COPY}`);
