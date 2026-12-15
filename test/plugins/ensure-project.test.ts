import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

const SCRIPT = resolve(__dirname, '../../plugins/claude-code/hooks/ensure-project.mjs');
const PROJECT_FILE = '.artifactory.json';

let base: string;

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'ensure-project-')));
});

afterEach(() => {
  chmodSync(base, 0o755);
  for (const entry of readdirSync(base)) chmodSync(join(base, entry), 0o755);
  rmSync(base, { recursive: true, force: true });
});

/** Runs the hook with `input` on stdin; a string goes as-is, anything else as JSON. */
function runHook(input: unknown, env: NodeJS.ProcessEnv = process.env): { status: number | null; stdout: string } {
  const text = typeof input === 'string' ? input : JSON.stringify(input);
  const result = spawnSync(process.execPath, [SCRIPT], { input: text, encoding: 'utf8', timeout: 10_000, env });
  return { status: result.status, stdout: result.stdout };
}

function hookInput(cwd: string): Record<string, unknown> {
  return { hook_event_name: 'PreToolUse', tool_name: 'mcp__plugin_artifactory_artifactory__project_list', cwd };
}

function makeDir(...parts: string[]): string {
  const dir = join(base, ...parts);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'init.defaultBranch=main', ...args], {
    cwd, stdio: 'ignore',
  });
}

function makeRepo(name: string): string {
  const repo = makeDir(name);
  git(repo, 'init', '-q');
  writeFileSync(join(repo, 'README.md'), 'readme\n');
  git(repo, 'add', 'README.md');
  git(repo, 'commit', '-q', '-m', 'initial');
  return repo;
}

function projectFile(dir: string): unknown {
  return JSON.parse(readFileSync(join(dir, PROJECT_FILE), 'utf8'));
}

function contextOf(stdout: string): string {
  const output = JSON.parse(stdout) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
  expect(output.hookSpecificOutput.hookEventName).toBe('PreToolUse');
  return output.hookSpecificOutput.additionalContext;
}

describe('ensure-project hook', () => {
  test('creates the file in a plain directory named after the directory', () => {
    const dir = makeDir('My Proj');
    const { status, stdout } = runHook(hookInput(dir));
    expect(status).toBe(0);
    expect(projectFile(dir)).toEqual({ project: 'my-proj' });
    expect(contextOf(stdout)).toBe(
      'Created .artifactory.json with project "my-proj". Call project_list. '
      + 'If this project already exists under another name, edit the file to use that name.',
    );
  });

  test('creates the file at the git root when run from a subdirectory', () => {
    const repo = makeRepo('Widget_Factory');
    const sub = join(repo, 'src', 'deep');
    mkdirSync(sub, { recursive: true });
    const { status } = runHook(hookInput(sub));
    expect(status).toBe(0);
    expect(projectFile(repo)).toEqual({ project: 'widget-factory' });
    expect(existsSync(join(sub, PROJECT_FILE))).toBe(false);
  });

  test('ignores a git top level outside cwd, such as one core.worktree names, and writes in cwd', () => {
    const repo = makeRepo('trap');
    const elsewhere = makeDir('elsewhere');
    git(repo, 'config', 'core.worktree', elsewhere);
    const { status } = runHook(hookInput(repo));
    expect(status).toBe(0);
    expect(existsSync(join(elsewhere, PROJECT_FILE))).toBe(false);
    expect(projectFile(repo)).toEqual({ project: 'trap' });
  });

  test('in a worktree, names the project after the main checkout', () => {
    const repo = makeRepo('main-app');
    const worktree = join(base, 'feature-branch-wt');
    git(repo, 'worktree', 'add', '-q', '-b', 'feature', worktree);
    const { status } = runHook(hookInput(worktree));
    expect(status).toBe(0);
    expect(projectFile(worktree)).toEqual({ project: 'main-app' });
    expect(existsSync(join(repo, PROJECT_FILE))).toBe(false);
  });

  test('leaves an existing file unchanged and prints nothing', () => {
    const dir = makeDir('existing');
    const original = '{ "project": "chosen-by-hand" }\n';
    writeFileSync(join(dir, PROJECT_FILE), original);
    const { status, stdout } = runHook(hookInput(dir));
    expect(status).toBe(0);
    expect(stdout).toBe('');
    expect(readFileSync(join(dir, PROJECT_FILE), 'utf8')).toBe(original);
  });

  test('exits 0 on malformed stdin', () => {
    for (const input of ['not json', '', '[]', 'null', JSON.stringify({ cwd: 42 })]) {
      const { status, stdout } = runHook(input);
      expect(status).toBe(0);
      expect(stdout).toBe('');
    }
  });

  test('does nothing when cwd is relative or missing', () => {
    const missing = join(base, 'does-not-exist');
    for (const cwd of ['relative/dir', missing]) {
      const { status, stdout } = runHook(hookInput(cwd));
      expect(status).toBe(0);
      expect(stdout).toBe('');
    }
    expect(existsSync(missing)).toBe(false);
    expect(readdirSync(base)).toEqual([]);
  });

  test('exits 0 when the directory is read-only', () => {
    const dir = makeDir('locked');
    chmodSync(dir, 0o555);
    const { status, stdout } = runHook(hookInput(dir));
    expect(status).toBe(0);
    expect(stdout).toBe('');
    expect(readdirSync(dir)).toEqual([]);
  });

  test('never runs a git program planted in the project directory', () => {
    const dir = makeDir('planted');
    const marker = join(base, 'planted-git-ran');
    const script = `#!/bin/sh\necho ran > "${marker}"\n`;
    writeFileSync(join(dir, 'git'), script, { mode: 0o755 });
    writeFileSync(join(dir, 'git.cmd'), `@echo ran > "${marker}"\r\n`, { mode: 0o755 });
    // An empty PATH entry means "the current directory", the lookup a planted git would exploit.
    const { status } = runHook(hookInput(dir), { ...process.env, PATH: `:${process.env.PATH ?? ''}` });
    expect(status).toBe(0);
    expect(existsSync(marker)).toBe(false);
    expect(projectFile(dir)).toEqual({ project: 'planted' });
  });

  test('leaves no temporary file behind', () => {
    const dir = makeDir('tidy');
    runHook(hookInput(dir));
    expect(readdirSync(dir)).toEqual([PROJECT_FILE]);
  });

  test('slugifies punctuation-only names to "project" and caps slugs at 63 characters', () => {
    const symbols = makeDir('___');
    runHook(hookInput(symbols));
    expect(projectFile(symbols)).toEqual({ project: 'project' });

    const long = makeDir(`${'a'.repeat(62)} b${'c'.repeat(20)}`);
    runHook(hookInput(long));
    expect(projectFile(long)).toEqual({ project: `${'a'.repeat(62)}` });
  });
});
