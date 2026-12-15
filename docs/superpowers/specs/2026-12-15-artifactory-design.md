# Artifactory design

Date: 2026-12-15. Status: approved by Alaina, 2026-12-15.

## Intent

Alaina runs four Claude Code accounts across several machines, often on the same projects. Each account's built-in Artifact tool publishes to its own claude.ai account, so a project's artifacts end up scattered across four galleries. Artifactory is one self-hosted server that all accounts publish to. It groups artifacts by project, serves them, records which account made each change, and gives agents shared SQL databases to collaborate through.

## Goals

- Agents publish, update, read, list, and delete artifacts through an MCP server whose tools resemble Anthropic's Artifact tool.
- Artifacts belong to projects. Every version records the account, machine, and directory that published it.
- Artifact pages can persist data: they query project databases from the browser.
- Agents create shared SQL databases, run any SQL against them, and read their schemas.
- One codebase runs on Node (local dev or a single server) and on Cloudflare Workers.
- Security is a primary requirement: only Alaina's machines and her own Google account can reach anything.
- A Claude Code plugin and a Codex plugin install the MCP server and skills.
- All code is tested. The implementation stays as small as it can.

## Non-goals

- Artifact types, comments, sharing, and public links.
- Other runtime capabilities: asking Claude from a page, connectors, uploads from a page, camera, microphone, location.
- Roles or multiple human users with different permissions.
- Postgres or any database besides SQLite and D1.

## Anti-goals

- Anything reachable without a machine secret or Alaina's login. No credential travels in a URL.
- An artifact page that can read or change anything through the management API.
- A front-end build pipeline, a monorepo, or a framework beyond Hono.

## Decisions Alaina made

- TypeScript on Hono, with two runtimes: Node and Cloudflare Workers.
- SQLite on Node; D1 on Cloudflare, supported first class.
- Google login with her own Google Cloud OAuth credentials and an email allowlist set in config.
- One shared secret per machine. Each tool call carries the account identity, taken from the account logged in to the coding harness, and every create and update is logged with it. The account is not an environment variable, because she switches accounts with `/login`.
- Pages may load scripts, styles, and fonts from a short CDN allowlist (cdnjs and Google Fonts). Pages ship other libraries as files in the artifact; on 2026-12-15 Alaina removed the npm-wide CDNs from the default.
- Shared databases use real SQL: one SQLite file per database on Node, one Durable Object per database on Cloudflare.
- Pages are served from a second hostname with its own login.
- A `.artifactory.json` file in the project root names the project. A Claude Code hook in the plugin creates it.
- Runaway queries are tolerated for now and listed under Future.
- Local dev supports mocked login and real Google login.
- All prose (docs, UI copy, skills, commit messages) follows the `writing-clearly-and-concisely` skill.

## Approaches considered

**Runtimes.** A: one Hono app with a Node entry point and a Worker entry point, and a storage adapter pair for each. B: Workers only, with Wrangler emulating D1 and R2 locally. B has one code path, but Wrangler's local mode is not meant for production, so it rules out a server on the tailnet. Alaina chose A.

**Shared databases.** A: real SQL, one isolated SQLite database each. B: JSON collections stored in the main database, with a filter language. B needs nothing new on Cloudflare, but it has no joins or aggregates, and the filter language is more code than passing SQL through. Alaina chose A.

**Serving untrusted pages.** A: one hostname, pages sandboxed, files and queries authorized by a signed token in the URL. B: a second hostname for pages, with its own login cookie. C: one hostname with no isolation. A fails the security requirement: a token works without login, and a script in the page could send it out. C lets a page script act on the management API as Alaina. Alaina chose B.

**Project identity.** A: hostname plus path. B: directory name. C: a `.artifactory.json` file in the project root. A splits one project across machines. B breaks when two projects share a name, when one project is cloned under two names, and in git worktrees. Alaina chose C.

## Architecture

One Hono app holds all routes. It depends on three interfaces, and each runtime supplies its own implementations.

| Interface | Purpose | Node | Cloudflare |
|---|---|---|---|
| `MetadataStore` | Projects, artifacts, versions, files, databases, audit log | Drizzle on better-sqlite3 | Drizzle on D1 |
| `BlobStore` | File contents, keyed by SHA-256 | Directory on disk | R2 bucket |
| `DatabaseEngine` | Create, drop, query, and describe one shared database | One SQLite file per database | One SQLite-backed Durable Object per database |

All shared code awaits store calls, because D1 is asynchronous. One Drizzle schema serves both metadata drivers.

The app answers on two origins and routes by the request's host:

- The **management origin** (`BASE_URL`) serves the gallery, login, the REST API, and the MCP server.
- The **content origin** (`CONTENT_URL`) serves artifact pages, their files, and database queries from pages. It has no management routes.

On Cloudflare the origins are two hostnames. On Node they are two ports, each published by `tailscale serve`.

A single package holds everything. Suggested layout, for the builder to adjust:

```
src/core/        domain logic and the three interfaces
src/node/        Node adapters and entry point
src/cloudflare/  Worker adapters, Durable Object, entry point
src/http/        REST routes, auth, page serving
src/mcp/         MCP tool definitions
src/ui/          gallery pages (Hono JSX, server-rendered)
plugins/         Claude Code and Codex plugins
test/
```

## Data model

- **project**: slug id, name, created time.
- **artifact**: id, project, title, description, current version number, created and updated times.
- **version**: artifact, number, optional label, account, machine, hostname, directory path, time.
- **file**: artifact, version, path, content type, size, blob hash. `index.html` is the page.
- **database**: id, project, name, account, machine, created time.
- **audit entry**: time, machine, account, action, target, detail.

A new version copies the previous version's file rows, then applies the files the publish names. Unchanged files share blobs, since blobs are keyed by hash. Deleting an artifact removes its rows; a blob is removed when no file references it.

The audit log records every write an agent or page makes: publish, edit, delete, database create and drop, and each database query that writes, with the SQL truncated to 500 characters.

## Project identity

A `.artifactory.json` file in the project root names the project:

```json
{ "project": "symbiotico" }
```

The project root is the git top-level directory, or the working directory when there is no repository. In a repository the file is committed, so every machine and worktree agrees.

In Claude Code, a plugin hook creates the file. It runs before any Artifactory MCP tool call (a `PreToolUse` hook matched to the server's tools), so it touches only directories where Artifactory is used. If the file is missing, the hook writes it with the directory name as the project and tells the agent that it made a new mapping. The skill then has the agent check `project_list` and correct the name if the project already exists under another one. In Codex, the skill gives the agent the same steps to do itself, unless Codex offers an equivalent hook.

The server still guards creation. A publish to an unknown project fails and lists the existing projects, unless the call passes `create_project: true`.

## Authentication

**Agents** send `Authorization: Bearer <machine secret>`. Config maps machine names to secrets, so the server knows the machine. Every tool takes a required `account` argument. The skill tells the agent to pass the email of the account logged in to its harness; Claude Code puts that email in the agent's context. The server rejects an account that is not in `ALLOWED_ACCOUNTS`.

The account is attribution, not access control: the agent reports it, and the machine secret is what grants access. The builder must verify two things: that the email in Claude Code's context updates after `/login` in a running session, and how Codex exposes its logged-in account. If the context goes stale, the skill needs another source, such as a CLI status command.

**People** log in on the management origin with Google's authorization-code flow. The server verifies the ID token, requires a verified email on the allowlist, and sets a signed session cookie: host-only, HttpOnly, SameSite=Lax, Secure except on localhost, valid seven days. Use a maintained OAuth library that runs on both runtimes.

**The content origin** has its own cookie, with its own name and signing purpose, so neither origin accepts the other's cookie. A request without it is redirected to the management origin, which checks the session (sending the person through Google if needed) and redirects back with a signed code that is valid for 60 seconds. The content origin exchanges the code for its cookie and strips the code from the URL.

**Mock login** is enabled by `AUTH_MODE=mock`. It shows a form that logs in as any allowlisted email without contacting Google. The server refuses to start in mock mode unless `BASE_URL` is a localhost address.

State-changing browser routes use POST and require an `Origin` header equal to their own origin. GET routes have no side effects. Management responses send `X-Content-Type-Options: nosniff` and `Cross-Origin-Resource-Policy: same-origin`, and allow no cross-origin requests. This matters most on Node, where the two origins share a hostname and browsers share cookies across ports.

**Exposure.** A tailnet server is reachable only from Alaina's machines. A Cloudflare Worker is on the public internet, so there the guarantee rests on Google login and machine secrets.

## Serving artifact pages

`CONTENT_URL/a/:artifactId/` is an artifact's stable link, and `CONTENT_URL/a/:artifactId/v/:n/` serves version `n`. Files resolve relative to the page. Every request needs the content cookie.

Pages run unsandboxed on the content origin. They cannot read the content cookie, which is HttpOnly, and they cannot use the management API, which is another origin.

Each page response carries a Content Security Policy:

- Scripts, styles, fonts, and images load from the content origin and from the hosts in `CDN_ALLOWLIST`. Inline scripts and styles are allowed.
- `connect-src` and `form-action` allow only the content origin, so a script cannot send data elsewhere by `fetch` or a form.

The default allowlist is `cdnjs.cloudflare.com`, `fonts.googleapis.com`, and `fonts.gstatic.com`. On 2026-12-15 Alaina removed `cdn.jsdelivr.net`, `unpkg.com`, and `esm.sh` from the default because each serves all of npm; pages ship those libraries as files.

One limit remains. All pages share the content origin, so a compromised script from an allowlisted CDN could read other projects' pages and databases while Alaina has a page open. The policy makes sending that data out hard, not impossible. Closing this would require a hostname per project, which a tailnet cannot provide.

## Page persistence

The server injects a small script into each served page. It defines `window.artifactory` with two functions:

- `query(database, sql, params)` runs one statement and returns `{ columns, rows, rowsWritten }`.
- `schema(database)` returns the database's tables and columns.

The script calls `CONTENT_URL/p/:project/db/:database/...` with the content cookie, and it knows its own project and artifact. Writes from pages are audited under the viewer's email and the artifact id.

## Shared databases

A database belongs to a project and has a name unique within it. Any machine secret, and any page, can use it.

`DatabaseEngine` exposes:

- `create(id)` and `drop(id)`.
- `exec(id, statements)`, where `statements` is a list of `{ sql, params }`. The list runs in one transaction and returns one result per statement.
- `schema(id)`, which returns tables, columns, types, and indexes.

Limits, enforced in shared code so both runtimes behave alike: 100 bound parameters per statement, 100 KB per statement, and 1,000 rows returned per statement, with a flag when a result is truncated. A statement may not begin with `BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT`, `ATTACH`, `DETACH`, or `PRAGMA`; the engine supplies the transaction, and `schema` covers introspection. `CREATE TRIGGER ... BEGIN ... END` is allowed.

Each database is its own SQLite file or Durable Object, so no query can read artifact metadata or another database.

Queries run inline on Node, without worker threads or timeouts. A runaway query can stall the Node server until it finishes.

**Schema introspection.** Cloudflare's docs do not say whether a Durable Object allows `sqlite_master` or `PRAGMA table_info`. A throwaway worker under `wrangler dev` (Wrangler 4.173.1, 2026-12-15) showed that both work, along with `PRAGMA index_list` and `CREATE TRIGGER`; the runtime refuses `BEGIN` and `ATTACH`. The first implementation task repeats this check on a deployed Durable Object. `schema` must hide the runtime's internal tables (`__cf_kv`, and `__miniflare_do_name` locally).

## Agent interface

A REST API under `/api` and an MCP server at `/mcp` call the same core functions. The MCP server is stateless streamable HTTP, built with `@modelcontextprotocol/server` and `@modelcontextprotocol/hono` (the v2 SDK's `createMcpHandler`).

Every tool takes `account`. Tools that write also take `hostname` and `directory`, which the skill fills from the machine.

| Tool | Does |
|---|---|
| `artifact_publish` | Creates an artifact, or publishes a new version of one. Takes project, title, description, label, and `files`: a list of `{ path, content, encoding }` with `utf8` or `base64` encoding. A `null` content removes a file. |
| `artifact_edit` | Applies `{ old_str, new_str }` edits to one file and publishes the result. Each `old_str` must occur exactly once; otherwise nothing is published. |
| `artifact_read` | Returns an artifact's metadata, file list, and the text of requested files. |
| `artifact_list` | Lists artifacts a page at a time, filtered by project, words in the title or description, last author, and update time. |
| `artifact_versions` | Lists an artifact's versions with account, machine, label, and time. |
| `artifact_delete` | Deletes an artifact permanently. |
| `project_list` | Lists projects. |
| `database_create`, `database_list`, `database_drop` | Manage a project's databases. |
| `database_query` | Runs a list of statements in one transaction. |
| `database_schema` | Returns a database's schema. |

Updates use optimistic concurrency. `artifact_publish` to an existing artifact and `artifact_edit` take `base_version`. If it is not the current version, the call fails with a conflict that names the current version and its author, so the agent re-reads and merges. `force: true` overrides.

Every result that names an artifact includes its content-origin URL.

MCP passes file contents inline, which suits text. For large or binary files, the REST API accepts a multipart upload, and the skill shows the `curl` command.

## Gallery UI

Server-rendered Hono JSX with one small stylesheet and no client framework.

```
Artifactory  All artifacts                      alaina@…  Log out
------------------------------------------------------------------
Projects
  symbiotico        12 artifacts   2 databases   updated 2h ago
  dotfiles           3 artifacts   0 databases   updated 4d ago

symbiotico
  Artifacts
    Pipeline dashboard     v7   work-laptop / account-2   2h ago
    Migration plan         v2   desktop / account-1       1d ago
  Databases
    tasks                  3 tables

Pipeline dashboard                          [Open]  [Delete]
  v7  "after review"   work-laptop / account-2   2h ago   [Open]
  v6                   desktop / account-1       1d ago   [Open]
```

**All artifacts** (`/artifacts`) lists the artifacts of every project. It and each project page show 50 artifacts at a time, most recently updated first, above a "Next page" link. Both have a plain GET form that filters by words, last author, and update dates; the all-artifacts page also filters by project. The filters live in the query string, so a filtered list can be bookmarked.

A database page shows its schema and row counts. Delete is the only write the UI offers.

## Plugins

Both plugins live in `plugins/` and share the same skills. Each machine sets `ARTIFACTORY_URL` and `ARTIFACTORY_SECRET`, which belong to the machine, not the account.

- **Claude Code**: `.claude-plugin/plugin.json`, `.mcp.json`, `skills/`, and the `PreToolUse` hook that creates `.artifactory.json`. The MCP entry has `"type": "http"`, a URL from `${ARTIFACTORY_URL}`, and a bearer header from `${ARTIFACTORY_SECRET}`.
- **Codex**: root `plugin.json`, `mcp.json`, `skills/`, plus a `.agents/plugins/marketplace.json` so `codex plugin marketplace add` can install it. The MCP entry uses `bearer_token_env_var`.

Skills:

- `artifactory`: when to publish, how to find the project and the account, how to publish and update, how to handle a version conflict, and the `curl` upload for binary files.
- `artifactory-database`: creating databases, reading the schema before querying, and using `window.artifactory` from a page.

## Configuration

Environment variables on Node; Wrangler vars and secrets on Cloudflare.

| Name | Purpose |
|---|---|
| `BASE_URL` | Management origin |
| `CONTENT_URL` | Content origin |
| `AUTH_MODE` | `google` or `mock` |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | OAuth credentials |
| `ALLOWED_EMAILS` | Comma-separated allowlist of people who may log in |
| `ALLOWED_ACCOUNTS` | Comma-separated list of agent accounts |
| `SESSION_SECRET` | Signs cookies and handoff codes |
| `MACHINE_SECRETS` | `name:secret` pairs, comma-separated |
| `CDN_ALLOWLIST` | Optional; replaces the default CDN hosts |
| `DATA_DIR` | Node only: holds the metadata database, blobs, and shared databases |

The server fails at startup when a required value is missing. No secret is written to the repository.

On a tailnet server, the Node process listens on two ports and `tailscale serve` supplies HTTPS for each. On Cloudflare, `wrangler deploy` binds D1, R2, the Durable Object class, and both hostnames.

## Testing

Vitest throughout, written test-first.

- **Contract suites.** One suite per interface, run against both implementations. Node adapters run directly. Cloudflare adapters run under `@cloudflare/vitest-pool-workers`.
- **Core logic.** Versioning, file carry-over, edits, conflicts, limits, and audit entries, against in-memory or temporary stores.
- **HTTP.** Auth rules for every route: no credentials, wrong secret, missing or unlisted account, non-allowlisted email, a management cookie sent to the content origin and the reverse, an expired or replayed handoff code, a POST with a foreign `Origin`, and a management route requested on the content host.
- **Page headers.** Every page response carries the content policy, and every management response carries its headers.
- **Google login.** The callback handler runs against a stubbed token endpoint. Alaina verifies the real flow by hand on localhost with her credentials; the README gives the Google Cloud setup steps.
- **MCP.** An MCP client drives the Node server end to end: publish, edit, conflict, read, database create, query, schema.
- **Hook.** The hook creates `.artifactory.json` in a git repository, in a worktree, and in a plain directory, and leaves an existing file alone.

## Future

- Contain runaway queries on Node with worker threads and timeouts, and cap database size.

## Left to the builder

- File and module names within the layout above.
- The OAuth library and the ID format for artifacts and databases.
- Whether to start from a `create-hono` template.
- How plugins share the skill files (copy step or symlink).
- Migration tooling for D1; Drizzle v1 writes one folder per migration, so check that Wrangler accepts the layout.
- Gallery styling.
