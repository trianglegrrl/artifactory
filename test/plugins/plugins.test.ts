import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, test } from 'vitest';

const ROOT = resolve(__dirname, '../..');
const PLUGINS = join(ROOT, 'plugins');
const SHARED_SKILLS = join(PLUGINS, 'skills');
const CLAUDE = join(PLUGINS, 'claude-code');
const CODEX = join(PLUGINS, 'codex');
const SKILL_NAMES = ['artifactory', 'artifactory-database'];

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

function readJson(...parts: string[]): Record<string, unknown> {
  return JSON.parse(readFileSync(join(ROOT, ...parts), 'utf8')) as Record<string, unknown>;
}

/** The YAML front matter of a SKILL.md as key/value pairs; values are single-line strings. */
function frontMatter(text: string): Record<string, string> {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!match) return {};
  return Object.fromEntries(match[1].split('\n').map((line) => {
    const at = line.indexOf(':');
    return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
  }));
}

describe('plugin manifests', () => {
  const manifests = [
    'plugins/claude-code/.claude-plugin/plugin.json',
    'plugins/claude-code/.mcp.json',
    'plugins/claude-code/hooks/hooks.json',
    'plugins/codex/plugin.json',
    'plugins/codex/hooks/hooks.json',
    '.claude-plugin/marketplace.json',
    '.agents/plugins/marketplace.json',
  ];

  test.each(manifests)('%s parses as a JSON object', (path) => {
    expect(readJson(path)).toBeTypeOf('object');
  });

  test('both plugins are named artifactory', () => {
    expect(readJson('plugins/claude-code/.claude-plugin/plugin.json').name).toBe('artifactory');
    const codex = readJson('plugins/codex/plugin.json');
    expect(codex).toMatchObject({ name: 'artifactory', version: expect.any(String), description: expect.any(String) });
  });

  test('the Claude Code MCP server sends the secret from ARTIFACTORY_SECRET as a bearer header', () => {
    const { mcpServers } = readJson('plugins/claude-code/.mcp.json') as { mcpServers: Record<string, unknown> };
    expect(mcpServers).toEqual({
      artifactory: {
        type: 'http',
        url: '${ARTIFACTORY_URL}/mcp',
        headers: { Authorization: 'Bearer ${ARTIFACTORY_SECRET}' },
      },
    });
  });

  test('the Codex plugin ships no MCP config; users register the server with codex mcp add', () => {
    for (const name of ['.mcp.json', 'mcp.json', '.app.json']) {
      expect(existsSync(join(CODEX, name)), name).toBe(false);
    }
    const codex = readJson('plugins/codex/plugin.json');
    expect(codex).not.toHaveProperty('mcpServers');
    expect(codex).not.toHaveProperty('apps');
  });

  test('the Claude Code hook runs ensure-project before every Artifactory tool', () => {
    const { hooks } = readJson('plugins/claude-code/hooks/hooks.json') as {
      hooks: { PreToolUse: { matcher: string; hooks: { type: string; command: string }[] }[] };
    };
    const [entry] = hooks.PreToolUse;
    expect(new RegExp(entry.matcher).test('mcp__plugin_artifactory_artifactory__artifact_publish')).toBe(true);
    expect(new RegExp(entry.matcher).test('mcp__other__artifact_publish')).toBe(false);
    expect(entry.hooks[0].command).toContain('${CLAUDE_PLUGIN_ROOT}/hooks/ensure-project.mjs');
  });

  test('the Codex hook runs the same script from the Codex plugin root', () => {
    const { hooks } = readJson('plugins/codex/hooks/hooks.json') as {
      hooks: { PreToolUse: { matcher: string; hooks: { command: string }[] }[] };
    };
    const [entry] = hooks.PreToolUse;
    expect(new RegExp(entry.matcher).test('mcp__artifactory__artifact_publish')).toBe(true);
    expect(entry.hooks[0].command).toContain('${PLUGIN_ROOT}/hooks/ensure-project.mjs');
    expect(readFileSync(join(CODEX, 'hooks/ensure-project.mjs'))).toEqual(readFileSync(join(CLAUDE, 'hooks/ensure-project.mjs')));
  });

  test('each marketplace lists its plugin at a path that exists', () => {
    const claude = readJson('.claude-plugin/marketplace.json') as { plugins: { name: string; source: string }[] };
    expect(claude.plugins).toEqual([expect.objectContaining({ name: 'artifactory', source: './plugins/claude-code' })]);
    const codex = readJson('.agents/plugins/marketplace.json') as { plugins: { name: string; source: { path: string } }[] };
    expect(codex.plugins).toEqual([expect.objectContaining({ name: 'artifactory' })]);
    expect(codex.plugins[0].source).toMatchObject({ source: 'local', path: './plugins/codex' });
    expect(existsSync(join(ROOT, codex.plugins[0].source.path, 'plugin.json'))).toBe(true);
  });
});

describe('skills', () => {
  test.each(SKILL_NAMES)('%s has name and description front matter', (name) => {
    const meta = frontMatter(readFileSync(join(SHARED_SKILLS, name, 'SKILL.md'), 'utf8'));
    expect(meta.name).toBe(name);
    expect(meta.description?.length).toBeGreaterThan(20);
  });

  test.each([CLAUDE, CODEX])('the skills in %s match plugins/skills byte for byte', (plugin) => {
    const shared = filesUnder(SHARED_SKILLS).map((f) => relative(SHARED_SKILLS, f)).sort();
    const copied = filesUnder(join(plugin, 'skills')).map((f) => relative(join(plugin, 'skills'), f)).sort();
    expect(copied).toEqual(shared);
    for (const file of shared) {
      expect(readFileSync(join(plugin, 'skills', file)), file).toEqual(readFileSync(join(SHARED_SKILLS, file)));
    }
  });
});

describe('secrets', () => {
  /** A long run of token characters that mixes upper case, lower case, and digits, or a known key prefix. */
  function secretShaped(text: string): string[] {
    const known = text.match(/\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[A-Z0-9]{16})\b/g) ?? [];
    const runs = (text.match(/[A-Za-z0-9+/=_-]{32,}/g) ?? [])
      .filter((run) => /[A-Z]/.test(run) && /[a-z]/.test(run) && /[0-9]/.test(run));
    return [...known, ...runs];
  }

  test('no file under plugins/ or in the marketplaces contains a secret-shaped string', () => {
    const files = [...filesUnder(PLUGINS), join(ROOT, '.claude-plugin/marketplace.json'), join(ROOT, '.agents/plugins/marketplace.json')];
    for (const file of files) {
      expect(secretShaped(readFileSync(file, 'utf8')), relative(ROOT, file)).toEqual([]);
    }
  });

  test('the secret check catches a token', () => {
    expect(secretShaped('Authorization: Bearer 9fQ2xLr7Tz0aB4cD8eF1gH5jK3mN6pS2vW')).toHaveLength(1);
  });
});

describe('skill text', () => {
  const skills = SKILL_NAMES.map((name) => readFileSync(join(SHARED_SKILLS, name, 'SKILL.md'), 'utf8'));
  const toolsSource = readFileSync(join(ROOT, 'src/mcp/tools.ts'), 'utf8');
  const registered = [...toolsSource.matchAll(/register\(server, ctx, '([a-z_]+)'/g)].map((m) => m[1]);
  /** Argument names such as artifact_id share the tool prefixes; they are not tool names. */
  const schemaSource = toolsSource + readFileSync(join(ROOT, 'src/http/api-schemas.ts'), 'utf8');
  const argumentNames = new Set([...schemaSource.matchAll(/\b([a-z_]+): z\./g)].map((m) => m[1]));

  test('no skill puts the secret variable inside a -H argument', () => {
    for (const text of skills) {
      expect(text).not.toMatch(/-H\s+(["'])[^"'\n]*ARTIFACTORY_SECRET[^"'\n]*\1/);
    }
  });

  test('the upload example feeds the bearer header to curl on stdin', () => {
    expect(skills[0]).toMatch(/printf 'Authorization: Bearer %s\\n' "\$ARTIFACTORY_SECRET" \|\s*\\?\s*curl[^\n]*\n?[^\n]*-H @-/);
  });

  test('the manual slug rule removes dashes left by the 63-character cut', () => {
    expect(skills[0]).toContain('cut to 63 characters, then remove any `-` left at the end');
  });

  test('every tool a skill names is registered, and every registered tool is named', () => {
    expect(registered).toHaveLength(12);
    const named = new Set(skills.flatMap((text) =>
      [...text.matchAll(/`((?:artifact|database)_[a-z_]+|project_list)`/g)].map((m) => m[1])
        .filter((name) => !argumentNames.has(name))));
    for (const tool of named) expect(registered, tool).toContain(tool);
    for (const tool of registered) expect([...named], tool).toContain(tool);
  });
});
