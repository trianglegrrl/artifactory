---
name: artifactory
description: Publish HTML pages (reports, dashboards, diagrams, prototypes) to the team's Artifactory server and update them later. Use when work would be clearer as a page than as terminal text, when the user wants something others can open by link, or when the user mentions Artifactory or an artifact.
---

# Publishing artifacts to Artifactory

Artifactory hosts HTML artifacts. Each belongs to a project, has numbered versions, and has a URL that the team opens in a browser. Use the `artifactory` MCP tools.

Publish a table, chart, diagram, long report, or anything meant for other readers. Answer in the terminal when the user wants a quick answer.

**Tools missing?**
- Claude Code: check that `ARTIFACTORY_URL` and `ARTIFACTORY_SECRET` are set (never print the secret), then have the user look at `/mcp`. If the built-in `claude-artifacts` server is listed there, it publishes to claude.ai, not here; `"enableArtifact": false` in `~/.claude/settings.json`, or in the project's `.claude/settings.local.json`, turns it off from the next session.
- Codex: the plugin brings only the skills and a hook. Ask the user to run this once per machine and restart Codex: `codex mcp add artifactory --url "$ARTIFACTORY_URL/mcp" --bearer-token-env-var ARTIFACTORY_SECRET`.

## Before the first call

1. **`account`** (every call): the email you are logged in as.
   - Claude Code: the `email` field of `claude auth status`. Run it again after a `/login` and whenever you are unsure; do not trust an email from earlier in the session.
   - Codex: `codex login status` omits the email. Read it from the stored ID token, printing nothing else:
     ```sh
     node -e 'const p=require("path"),f=p.join(process.env.CODEX_HOME||p.join(require("os").homedir(),".codex"),"auth.json");const t=JSON.parse(require("fs").readFileSync(f,"utf8")).tokens.id_token;console.log(JSON.parse(Buffer.from(t.split(".")[1],"base64url")).email)'
     ```
     Never print `auth.json` or a token. If the command fails, ask the user.
2. **`hostname`** (writes): the output of `hostname`.
3. **`directory`** (writes): the project root, from `git rev-parse --show-toplevel`, or the working directory outside a repository.
4. **`project`**: the `project` field of `.artifactory.json` at the project root. A hook creates the file before the first call (in Codex, only once the user trusts the plugin's hooks). If it is missing, write `{ "project": "<slug>" }`. To make the slug:
   - Take the name of the main checkout's directory. In a worktree, that is the parent of `git rev-parse --path-format=absolute --git-common-dir`.
   - Lower-case it, replace each run of characters other than a-z and 0-9 with `-`, and trim `-` from both ends.
   - Cut it to 63 characters and trim any final `-`. If nothing is left, use `project`.
5. **Reuse projects.** Call `project_list`. If the project exists under a similar name (`my-app`, `myapp`), put that name in `.artifactory.json` instead of creating a near-duplicate.

## Publish

Every version needs an `index.html`. Content is inline text; for binary content, pass base64 with `encoding: "base64"`.

```json
artifact_publish {
  "account": "you@example.com", "hostname": "laptop", "directory": "/home/you/src/my-app",
  "project": "my-app", "create_project": true,
  "title": "Load test results", "description": "p95 latency by endpoint, December run.",
  "files": [
    { "path": "index.html", "content": "<!doctype html><html><head><title>Load test</title></head><body>...</body></html>" },
    { "path": "logo.png", "content": "iVBORw0KGgo...", "encoding": "base64" }
  ]
}
```

Pass `create_project: true` only when `project_list` lacks the project. The result has `id`, `currentVersion`, and `url`; give the user the `url`.

## Update

Pass `artifact_id` and `base_version`, the version you last read. List only changed files; the rest carry over. Set `content` to `null` to remove a file.

```json
artifact_publish {
  "account": "you@example.com", "hostname": "laptop", "directory": "/home/you/src/my-app",
  "project": "my-app", "artifact_id": "k3v9x2m7q1ab", "base_version": 3, "label": "Add December data",
  "files": [{ "path": "index.html", "content": "..." }]
}
```

For a small text change, use `artifact_edit`. Each `old_str` must occur exactly once in the file.

```json
artifact_edit {
  "account": "you@example.com", "hostname": "laptop", "directory": "/home/you/src/my-app",
  "artifact_id": "k3v9x2m7q1ab", "base_version": 4, "path": "index.html",
  "edits": [{ "old_str": "<h1>Draft</h1>", "new_str": "<h1>Final</h1>" }]
}
```

**On a conflict,** someone published after your base version. Call `artifact_read` with `paths` naming the files you changed, merge your changes into the current text, and publish with the new `base_version`. Pass `force: true` only when the user tells you to discard the other version.

## Find, inspect, delete

- `artifact_list`: filter by `project`, `q` (words in the title or description), `author`, `updated_since`, and `updated_before`. It returns `{ artifacts, nextCursor }`; pass `nextCursor` as `cursor` for the next page. It omits file lists, which `artifact_read` returns.
- `artifact_versions`: who published each version, from where, and when.
- `artifact_delete`: only when the user asks to remove an artifact.

## Upload large or binary files with curl

Use the REST upload for binary files, files over 1 MB, and vendored libraries. Limits: 10 MB per file, 50 MB per publish.

The server URL and machine secret are in `ARTIFACTORY_URL` and `ARTIFACTORY_SECRET`. Protect the secret: pass the header on stdin with `-H @-`, as below, so it appears in no process's arguments. Never echo it, print it, or write it to a file, and never add `curl -v`, `--trace`, or `set -x`, which print it.

```sh
printf 'Authorization: Bearer %s\n' "$ARTIFACTORY_SECRET" | curl -sS -X POST "$ARTIFACTORY_URL/api/artifacts/upload" \
  -H @- \
  -H "X-Artifactory-Account: you@example.com" \
  -H "X-Artifactory-Hostname: $(hostname)" \
  -H "X-Artifactory-Directory: $(git rev-parse --show-toplevel)" \
  --form-string 'meta={"project":"my-app","create_project":true,"title":"Demo video"}' \
  -F 'index.html=@dist/index.html' \
  -F 'media/demo.mp4=@out/demo.mp4' \
  -F 'vendor/chart.umd.js=@vendor/chart.umd.js'
```

`meta` takes the fields of `artifact_publish` except `files`. Every other part is a file, named by its path in the artifact. To update, add `artifact_id` and `base_version` to `meta` (`{"project":"my-app","artifact_id":"k3v9x2m7q1ab","base_version":5}`) and send only changed files. The response is `{ "success": true, "data": { ... "url": ... }, "error": null }`.

## Libraries, fonts, and data

A page loads scripts, styles, fonts, and images only from its own files, `cdnjs.cloudflare.com`, `fonts.googleapis.com`, and `fonts.gstatic.com`. Every other host is blocked, including jsDelivr, unpkg, and esm.sh, and a page cannot fetch data from other hosts. Put data in the artifact's files or in a project database (see the `artifactory-database` skill).

Prefer to ship a library with the artifact:

1. Pick a single-file build from the package's `dist/` (UMD or bundled ESM); a module that imports from a CDN fails. If there is none, bundle one locally (`npx esbuild --bundle`).
2. Confirm that the version exists (`npm view chart.js version` prints the latest), then download that exact version into `vendor/`, next to `index.html`.
   ```sh
   mkdir -p vendor && curl -fsSL https://cdn.jsdelivr.net/npm/chart.js@4.4.7/dist/chart.umd.js -o vendor/chart.umd.js
   ```
3. Reference it by relative path: `<script src="vendor/chart.umd.js"></script>`.
4. Record its name, exact version, and source URL in `vendor/VERSIONS.txt` in the artifact.
5. Publish it with the curl upload, one part per file (`-F 'vendor/chart.umd.js=@vendor/chart.umd.js'`), so that its contents never enter the conversation.
6. In later versions, omit unchanged vendor files. They carry over, and the server stores identical files once.

For fonts, use system fonts, Google Fonts, or `.woff2` files shipped in the artifact and referenced from your CSS.
