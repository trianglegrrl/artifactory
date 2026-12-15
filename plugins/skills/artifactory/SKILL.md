---
name: artifactory
description: Publish HTML pages (reports, dashboards, diagrams, prototypes) to the team's Artifactory server and update them later. Use when work would be clearer as a page than as terminal text, when the user wants something others can open by link, or when the user mentions Artifactory or an artifact.
---

# Publishing artifacts to Artifactory

Artifactory hosts HTML artifacts. Each artifact belongs to a project, has numbered versions, and has a URL that people on the team open in a browser. You reach it through the `artifactory` MCP tools.

In Codex, the plugin brings only these skills and a hook; the server is registered once per machine with `codex mcp add artifactory --url "$ARTIFACTORY_URL/mcp" --bearer-token-env-var ARTIFACTORY_SECRET`. If the Artifactory tools are missing, ask the user to run that command and restart Codex.

Publish when the work would be clearer as a page (a table, chart, diagram, or long report) or when it is meant for other people to read. Answer in the terminal when the user only wants a quick answer.

## Before the first call

1. **Account.** Every tool call passes `account`: the email of the account you are logged in as.
   - Claude Code: run `claude auth status` and use the `email` field of its JSON output. Run it again after the user switches accounts with `/login`, and whenever you are unsure; do not rely on an email you remember from earlier in the session.
   - Codex: `codex login status` names the login method but not the email. Read the email from the ID token Codex stores, printing nothing else:
     ```sh
     node -e 'const p=require("path"),f=p.join(process.env.CODEX_HOME||p.join(require("os").homedir(),".codex"),"auth.json");const t=JSON.parse(require("fs").readFileSync(f,"utf8")).tokens.id_token;console.log(JSON.parse(Buffer.from(t.split(".")[1],"base64url")).email)'
     ```
     Never print `auth.json` or any token. If the command fails, ask the user which email to use.
2. **Hostname.** Writing calls also pass `hostname`, the output of the `hostname` command.
3. **Project root.** The project root is the output of `git rev-parse --show-toplevel`, or the working directory outside a git repository. Writing calls pass it as `directory`.
4. **Project.** Read `.artifactory.json` at the project root; its `project` field is the project slug. A hook creates this file before the first Artifactory call (in Codex, only once the user has trusted the plugin's hooks). If the file is missing, create it yourself: `{ "project": "<slug>" }`, where the slug is the name of the main checkout's directory (in a worktree, the parent directory of `git rev-parse --path-format=absolute --git-common-dir`), lower-cased, with every run of characters other than a-z and 0-9 replaced by `-`, leading and trailing `-` removed, then cut to 63 characters, then remove any `-` left at the end; use `project` if nothing is left.
5. **Reuse projects.** Call `project_list`. If the project already exists under a slightly different name (`my-app` versus `myapp`), edit `.artifactory.json` to use the existing name instead of creating a near-duplicate.

## Publish a new artifact

Every version must contain `index.html`. File content is inline text by default; for binary content pass base64 with `encoding: "base64"`.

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

Pass `create_project: true` only when `project_list` showed the project does not exist yet. The result carries `id`, `currentVersion`, and `url`. Give the user the `url`; it is the link to the page.

## Update an artifact

Pass `artifact_id` and `base_version`, the version you last read. List only the files that change; files you leave out carry over. Set `content` to `null` to remove a file.

```json
artifact_publish {
  "account": "you@example.com", "hostname": "laptop", "directory": "/home/you/src/my-app",
  "project": "my-app", "artifact_id": "k3v9x2m7q1ab", "base_version": 3, "label": "Add December data",
  "files": [{ "path": "index.html", "content": "..." }]
}
```

For a small text change, use `artifact_edit` instead of republishing the file. Each `old_str` must occur exactly once in the file.

```json
artifact_edit {
  "account": "you@example.com", "hostname": "laptop", "directory": "/home/you/src/my-app",
  "artifact_id": "k3v9x2m7q1ab", "base_version": 4, "path": "index.html",
  "edits": [{ "old_str": "<h1>Draft</h1>", "new_str": "<h1>Final</h1>" }]
}
```

**On a conflict error,** someone else published since your base version. Call `artifact_read` with `paths: ["index.html"]` (and any other files you changed), merge your changes into the current text, and publish again with the new `base_version`. Never pass `force: true` unless the user tells you to discard the other version.

Other tools: `artifact_list` (narrow it with `project`, `q` for words in the title or description, `author`, `updated_since`, and `updated_before`; it returns `{ artifacts, nextCursor }`, so pass `nextCursor` as `cursor` for the next page; it leaves out file lists, so use `artifact_read` for those), `artifact_versions` (who published each version, from where, and when), and `artifact_delete` (only when the user asks to remove an artifact).

## Large or binary files: upload with curl

For binary files, any file over 1 MB, or vendored libraries (see "Libraries and fonts"), use the REST multipart upload instead of inline content. The server URL and machine secret are in the `ARTIFACTORY_URL` and `ARTIFACTORY_SECRET` environment variables. Feed the authorization header to curl on stdin with `-H @-`, as below, so the secret never appears in any process's arguments; never echo it, print it, or write it into a file or a command's output. Never run this command with `curl -v`, `--trace`, or `set -x`: each one prints the secret.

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

To publish a later version, use the same command with `artifact_id` and `base_version` in `meta` (for example `{"project":"my-app","artifact_id":"k3v9x2m7q1ab","base_version":5}`) and send only the files that changed.

The `meta` field takes the same fields as `artifact_publish` except `files`. Each other part is one file, and its field name is the file's path in the artifact. The response is `{ "success": true, "data": { ... "url": ... }, "error": null }`. Limits: 10 MB per file and 50 MB per publish.

## Libraries and fonts

A page may load scripts, styles, fonts, and images only from its own files and from `cdnjs.cloudflare.com`, `fonts.googleapis.com`, and `fonts.gstatic.com`. Every other host is blocked, including jsDelivr, unpkg, and esm.sh. A page also cannot fetch data from other hosts. Bundle data into the artifact's own files, or keep it in a project database (see the `artifactory-database` skill).

Prefer shipping a library with the artifact:

1. Download a pinned, exact version into a `vendor/` folder next to `index.html`. Confirm the version exists first (`npm view chart.js version` prints the latest).
   ```sh
   mkdir -p vendor && curl -fsSL https://cdn.jsdelivr.net/npm/chart.js@4.4.7/dist/chart.umd.js -o vendor/chart.umd.js
   ```
2. Reference it with a relative path: `<script src="vendor/chart.umd.js"></script>`.
3. Choose a single-file build, a UMD or bundled ESM file from the package's `dist/`. A module that imports other files from a CDN fails, because those imports are blocked. If a package has no single-file build, bundle it locally (for example `npx esbuild --bundle`) and ship the output.
4. Publish library files with the curl upload, not inline through the MCP tool, so their contents never pass through the conversation. Add each vendored file as one more part; the part's field name is its path:
   ```sh
   -F 'index.html=@dist/index.html' \
   -F 'vendor/chart.umd.js=@vendor/chart.umd.js'
   ```
5. Add a line per library to `vendor/VERSIONS.txt` in the artifact: name, exact version, and source URL.
6. On later versions, leave unchanged vendor files out of the publish. The server carries them forward, and identical files are stored once across all artifacts.

Fonts: use system fonts, load Google Fonts, or ship `.woff2` files in the artifact and reference them from your CSS.
