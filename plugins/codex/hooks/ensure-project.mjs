#!/usr/bin/env node
// Runs before every Artifactory tool call. When the project root has no .artifactory.json, it writes one
// naming the project after the main checkout and tells the agent so. It has no dependencies, uses no
// network, writes only in the agent's directory or the git top level above it, never replaces an
// existing file, and always exits 0.
import { execFileSync } from 'node:child_process';
import { linkSync, lstatSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';

const PROJECT_FILE = '.artifactory.json';
const GIT_TIMEOUT_MS = 2000;
const MAX_SLUG_LENGTH = 63;

/** The server's slug rule: lower case, runs outside a-z0-9 become "-", no edge dashes, at most 63 characters. */
function slugify(name) {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const capped = slug.slice(0, MAX_SLUG_LENGTH).replace(/-+$/, '');
  return capped === '' ? 'project' : capped;
}

function readCwd() {
  try {
    const input = JSON.parse(readFileSync(0, 'utf8'));
    const cwd = input?.cwd;
    if (typeof cwd !== 'string' || !isAbsolute(cwd) || !statSync(cwd).isDirectory()) return null;
    return cwd;
  } catch {
    return null;
  }
}

/**
 * Git's trimmed output for `dir`, or null when git is missing, fails, or times out. The project directory
 * is untrusted, so it is passed with -C and never used as the process cwd, where a planted `git` could be
 * found by a PATH lookup (an empty PATH entry, or the Windows current-directory search).
 */
function git(dir, args) {
  try {
    const out = execFileSync('git', ['-C', dir, ...args], {
      cwd: dirname(process.execPath),
      env: { ...process.env, NoDefaultCurrentDirectoryInExePath: '1' },
      encoding: 'utf8', timeout: GIT_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return out === '' ? null : out;
  } catch {
    return null;
  }
}

/** True when `dir` is `cwd` or one of its ancestors. */
function containsCwd(dir, cwd) {
  try {
    const rel = relative(realpathSync(dir), realpathSync(cwd));
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
  } catch {
    return false;
  }
}

/**
 * The git top level when it is cwd or an ancestor of it, else cwd. A repository's config can point
 * core.worktree anywhere, and the hook must not write outside the directory the agent works in.
 */
function projectRoot(cwd) {
  const top = git(cwd, ['rev-parse', '--show-toplevel']);
  return top && isAbsolute(top) && containsCwd(top, cwd) ? top : cwd;
}

/** The main checkout's directory name, so a worktree takes its repository's name. */
function projectName(root) {
  const common = git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (common && isAbsolute(common) && basename(common) === '.git') return basename(dirname(common));
  return basename(root);
}

function exists(path) {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Writes a temporary file, then hard-links it into place: the link fails if the target appeared meanwhile,
 * so an existing file always wins and readers never see a partial file. Returns whether this call wrote it.
 */
function writeOnce(target, text) {
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(temp, text, { flag: 'wx' });
    linkSync(temp, target);
    return true;
  } catch {
    return false;
  } finally {
    try {
      unlinkSync(temp);
    } catch {
      // The temporary file was never created.
    }
  }
}

function main() {
  const cwd = readCwd();
  if (!cwd) return;
  const root = projectRoot(cwd);
  const target = join(root, PROJECT_FILE);
  if (exists(target)) return;
  const slug = slugify(projectName(root));
  if (!writeOnce(target, `${JSON.stringify({ project: slug }, null, 2)}\n`)) return;
  const additionalContext = `Created ${PROJECT_FILE} with project "${slug}". Call project_list. `
    + 'If this project already exists under another name, edit the file to use that name.';
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext } }));
}

try {
  main();
} catch {
  // Never block the tool call.
}
process.exitCode = 0;
