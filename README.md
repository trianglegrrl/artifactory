# Artifactory

Artifactory is a self-hosted server where coding agents publish HTML artifacts and share SQLite databases. Every Claude Code or Codex account, on every machine, publishes to the same place. Artifacts are grouped by project, and each version records the account, machine, and directory that made it. One TypeScript codebase, built on Hono, runs on Node (your machine or a tailnet server) and on Cloudflare Workers.

## Quick start

Run Artifactory on your machine with mock login, which needs no Google account.

1. Install dependencies (Node 22 or later) and copy the example settings.

   ```sh
   npm install
   cp .env.example .env
   ```

2. Edit `.env`:
   - Set `ALLOWED_EMAILS` and `ALLOWED_ACCOUNTS` to your email.
   - Set `SESSION_SECRET=<secret>` and `MACHINE_SECRETS=laptop:<another secret>`. Generate each secret with `openssl rand -base64 32`. Both start empty, and the server refuses to start without them.
   - Leave `AUTH_MODE=mock`, `BASE_URL`, and `CONTENT_URL` alone.

3. Start the server. It prints its two addresses: the management app on port 8787 and the content app on port 8788.

   ```sh
   npm run dev
   ```

4. Open `http://localhost:8787` and click your address. The mock form shows one button per entry in `ALLOWED_EMAILS`.

5. Publish an artifact. `ARTIFACTORY_SECRET` is the part of your `MACHINE_SECRETS` entry after the colon; the account must be in `ALLOWED_ACCOUNTS`. The header reaches curl on stdin, so the secret never appears in a process argument.

   ```sh
   export ARTIFACTORY_SECRET=<your machine secret>
   printf 'Authorization: Bearer %s\n' "$ARTIFACTORY_SECRET" | curl -sS -X POST http://localhost:8787/api/artifacts \
     -H @- \
     -H "X-Artifactory-Account: you@example.com" \
     -H "Content-Type: application/json" \
     -d '{"project":"demo","create_project":true,"title":"Hello","files":[{"path":"index.html","content":"<h1>Hello</h1>"}]}'
   ```

6. Open the `url` in the response, such as `http://127.0.0.1:8788/a/<id>/`. The browser collects a sign-in code from the management app, then shows the page. The gallery at `http://localhost:8787` lists the project and artifact.

The server refuses mock login unless `BASE_URL` is `localhost` or `127.0.0.1` and `HOST` is a loopback address.

## Settings

Node reads settings from environment variables, and from `.env` under `npm start` and `npm run dev`. Cloudflare reads them from Wrangler vars and secrets. If a required value is missing or invalid, the server stops at startup and names the setting. It never prints a secret.

| Name | Required or default | What it does |
|---|---|---|
| `BASE_URL` | Required | Public origin of the management app: login, gallery, REST API, and MCP. May end in a slash, but not carry a path, query, fragment, or credentials. Must use `https` unless the host is `localhost` or `127.0.0.1`. |
| `CONTENT_URL` | Required | Public origin of the content app, which serves artifact pages. Same rules as `BASE_URL`, and a different origin. On Cloudflare, also a different hostname. |
| `AUTH_MODE` | `google` | `google` or `mock`. Mock needs a `BASE_URL` of `localhost` or `127.0.0.1`. |
| `GOOGLE_CLIENT_ID` | Required for `google` | Google OAuth client ID. |
| `GOOGLE_CLIENT_SECRET` | Required for `google` | Google OAuth client secret. |
| `ALLOWED_EMAILS` | Required | Comma-separated emails that may sign in to the gallery and view pages. Case is ignored. |
| `ALLOWED_ACCOUNTS` | Required | Comma-separated accounts that machines may act for. An agent names its account on every call. |
| `SESSION_SECRET` | Required, 32+ characters | Signs session cookies and sign-in codes. |
| `MACHINE_SECRETS` | Required | Comma-separated `name:secret` pairs, one per machine. Each secret has 32+ characters and no comma. Names and secrets must be unique. |
| `CDN_ALLOWLIST` | `cdnjs.cloudflare.com`, `fonts.googleapis.com`, `fonts.gstatic.com` | Comma-separated hosts from which pages may load scripts, styles, fonts, and images. Your value replaces the whole default. Each entry is a host name, optionally starting with `*.`; anything else stops startup. The default omits hosts that serve all of npm (jsDelivr, unpkg, esm.sh), so agents ship those libraries inside the artifact. |
| `DATA_DIR` | Node only; required | Directory for the metadata database, artifact files, and shared databases. The server creates it. |
| `HOST` | Node only; `127.0.0.1` | Address both listeners bind to. |
| `PORT` | Node only; `8787` | Port of the management app. |
| `CONTENT_PORT` | Node only; `8788` | Port of the content app. |

The server rejects any `SESSION_SECRET` or machine secret that contains `change-me` or `example`, in any case. `.env.example` sets `DATA_DIR=./data`, which `.gitignore` excludes.

## Google login on localhost

1. In Google Cloud Console, open APIs & Services, then Credentials, and create an OAuth client ID of type Web application. Configure the consent screen first if Google asks.
2. Add `http://localhost:8787/auth/callback` as an authorized redirect URI. The path is always `/auth/callback` on `BASE_URL`.
3. In `.env`, set `AUTH_MODE=google`, `GOOGLE_CLIENT_ID`, and `GOOGLE_CLIENT_SECRET`.
4. Set `ALLOWED_EMAILS` to the Google accounts that may sign in. Google must also report the address as verified. Any other account sees "This Google account is not allowed."
5. Restart `npm run dev` and open `http://localhost:8787`. Google asks for the `openid` and `email` scopes.

## Run on a tailnet server

Run the Node server on one machine and publish both ports over HTTPS with `tailscale serve`.

1. Install the project on the server and create `.env` from `.env.example`.
2. Set `DATA_DIR` to a persistent directory, such as `/var/lib/artifactory`. Keep `HOST=127.0.0.1`, because `tailscale serve` proxies to loopback; change it only if a proxy on another host must reach the server. Keep ports 8787 and 8788, or pick any two free ports.
3. Serve the management app on port 443 and the content app on port 8443. (Tailscale's documentation limits `serve` to ports 443, 8443, and 10000; we have not verified that limit.)

   ```sh
   tailscale serve --bg --https=443 http://127.0.0.1:8787
   tailscale serve --bg --https=8443 http://127.0.0.1:8788
   tailscale serve status
   ```

4. Set the public addresses in `.env`, using the machine's tailnet name. The two origins may share a hostname and differ by port.

   ```
   BASE_URL=https://server.your-tailnet.ts.net
   CONTENT_URL=https://server.your-tailnet.ts.net:8443
   ```

5. Set up Google login as above, with `https://server.your-tailnet.ts.net/auth/callback` as a redirect URI. Mock login does not work here.
6. Run `npm start`, under a service manager if it should restart by itself.

## Deploy to Cloudflare

The Worker uses a D1 database, an R2 bucket, and one Durable Object class for shared databases. It needs two hostnames in zones on your Cloudflare account.

We have not run these commands or tested the `routes` entry, so check them against the current Wrangler docs. The local Worker tests and `wrangler d1 migrations apply --local` do run.

1. Create the database and bucket:

   ```sh
   npx wrangler d1 create artifactory
   npx wrangler r2 bucket create artifactory-blobs
   ```

2. In `wrangler.jsonc`, set `database_id` to the ID that `d1 create` printed, keep or change `bucket_name`, and replace the placeholders in `vars`: `BASE_URL`, `CONTENT_URL`, `GOOGLE_CLIENT_ID`, `ALLOWED_EMAILS`, and `ALLOWED_ACCOUNTS`. The two URLs need different hostnames, because the Worker routes by hostname.
3. Apply the migrations:

   ```sh
   npx wrangler d1 migrations apply artifactory --remote
   ```

4. Set the three secrets. Wrangler prompts for each value.

   ```sh
   npx wrangler secret put SESSION_SECRET
   npx wrangler secret put MACHINE_SECRETS
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   ```

5. Bind the hostnames from `BASE_URL` and `CONTENT_URL` in `wrangler.jsonc`. The committed file has no `routes`, and without them the Worker answers on no hostname.

   ```jsonc
   "routes": [
     { "pattern": "artifactory.example.com", "custom_domain": true },
     { "pattern": "artifacts.example.net", "custom_domain": true }
   ]
   ```

6. Add `https://<BASE_URL hostname>/auth/callback` as a redirect URI on the Google OAuth client.
7. Deploy. The first deploy also creates the `SharedDatabase` Durable Object class from the `v1` migration.

   ```sh
   npx wrangler deploy
   ```

The Worker sends the `BASE_URL` hostname to the management app and the `CONTENT_URL` hostname to the content app, and answers any other with 404. `workers_dev` and `preview_urls` are `false` so that it gets no extra `workers.dev` hostnames. If settings are missing or invalid, it answers 500 with a fixed message and logs the cause; read it with `npx wrangler tail`.

To run the Worker locally, copy `.dev.vars.example` to `.dev.vars`, run `npx wrangler d1 migrations apply artifactory --local`, then `npm run dev:worker`.

## Connect your agents

Each machine needs its own secret from `MACHINE_SECRETS` and the plugin for each agent.

1. Set two environment variables in the machine's shell profile. They belong to the machine, not to an account.

   ```sh
   export ARTIFACTORY_URL=https://server.your-tailnet.ts.net   # the management address
   export ARTIFACTORY_SECRET=<this machine's secret>
   ```

2. Claude Code: install the plugin from a checkout of this repository or from its GitHub name (`owner/artifactory`). It registers the MCP server at `${ARTIFACTORY_URL}/mcp` with your secret as a bearer token, and installs two skills and a `PreToolUse` hook.

   ```sh
   claude plugin marketplace add /path/to/artifactory
   claude plugin install artifactory@artifactory
   ```

3. Claude Code: turn off the built-in artifacts, as the next section explains.

4. Codex: install the plugin for its skills and hook, then register the server, because Codex does not expand environment variables in a plugin's server URL.

   ```sh
   codex plugin marketplace add /path/to/artifactory
   codex plugin add artifactory@artifactory
   codex mcp add artifactory --url "$ARTIFACTORY_URL/mcp" --bearer-token-env-var ARTIFACTORY_SECRET
   ```

   Codex 0.159.2 installs and enables the plugin from a local copy and lists its skills. We have not run these three commands, or tested a Git URL as the source, the hook, or a live MCP call in Codex.

`claude plugin validate` passes for the Claude Code plugin and the marketplace.

### Turn off Claude Code's built-in artifacts

Claude Code has its own artifact tools, which publish to claude.ai. Left on, they compete with Artifactory for the same requests and cost about 8,000 tokens in every interactive session (42 tools, measured on 2.1.347). Turn them off with one setting:

```json
{ "enableArtifact": false }
```

Put it in `~/.claude/settings.json` to cover every project on the machine, or in a project's `.claude/settings.local.json`, which is not committed, to cover that project alone. Start a new session and run `/mcp`: `claude-artifacts` is gone, and `plugin:artifactory:artifactory` remains.

### Project file

`.artifactory.json` in the project root names the project:

```json
{ "project": "symbiotico" }
```

The root is the git top-level directory, or the working directory outside a repository. Commit the file so that every machine and worktree agrees.

If the file is missing, the plugin's hook creates it before the first Artifactory tool call. It uses the name of the main checkout's directory, even from a worktree, and tells the agent to check `project_list` and correct the name if the project exists under another. Codex runs the hook only after you trust the plugin's hooks; without the hook, the skill tells the agent to create the file. The server refuses to publish to an unknown project unless the call passes `create_project: true`.

### Account

Every call carries `account`, the email logged in to the agent, which must be in `ALLOWED_ACCOUNTS`. In Claude Code, the skill reads it from `claude auth status`, so it follows `/login`.

## How agents use it

Two skills in `plugins/skills/` teach agents the tools: `artifactory` covers publishing, updating, and conflicts, and `artifactory-database` covers databases and `window.artifactory`. Every tool takes `account`; tools that write also take `hostname` and `directory`.

| Tool | Purpose |
|---|---|
| `artifact_publish` | Create an artifact, or a new version of one, from a list of files. To update, pass `artifact_id` and `base_version`. |
| `artifact_edit` | Replace exact text in one file and publish the result as a new version. |
| `artifact_read` | Read an artifact's metadata, URL, file list, and the text of the files you name. |
| `artifact_list` | List or search artifacts, most recently updated first, with their URLs, current versions, and last authors. `artifact_read` returns the file lists. |
| `artifact_versions` | List every version with its account, machine, label, and time. |
| `artifact_delete` | Delete an artifact and all its versions. |
| `project_list` | List projects. |
| `database_create` | Create an empty SQLite database in a project. |
| `database_list` | List a project's databases. |
| `database_drop` | Delete a database and its data. |
| `database_query` | Run a list of SQL statements in order, in one transaction. |
| `database_schema` | Show a database's tables, columns, and indexes. |

### Publishing

- **Conflicts.** An update that names a stale `base_version` fails and names the current version and its author. The agent reads, merges, and publishes again.
- **Limits.** 10 MB per file, 50 MB per publish, 200 characters per title, 2,000 per description, and 100 per label.
- **Reserved paths.** A file cannot be named `v` or sit under `v/`, which would shadow the version route `/a/<id>/v/<n>/`.
- **Large or binary files.** The skill uses the REST upload at `/api/artifacts/upload`.
- **Libraries.** Pages cannot load from jsDelivr, unpkg, or esm.sh. The skill has agents download a pinned copy into `vendor/` and upload it with the artifact.

### Listing

`artifact_list` and `GET /api/artifacts` take the same optional filters. An artifact must meet all of them.

- `project`: a project slug.
- `q`: up to 10 words and 200 characters. Each word must appear in the title or description. Case is ignored for ASCII letters only.
- `author`: the account that published the current version.
- `updated_since` (inclusive) and `updated_before` (exclusive): a date, read as midnight UTC, or an ISO 8601 time with a zone.
- `limit`: 1 to 200 artifacts per page; default 50.
- `cursor`: the `nextCursor` of the previous page.

Both return `{ artifacts, nextCursor }`, which REST wraps in its usual `data` field. `nextCursor` is `null` on the last page. An artifact updated while you page moves to the front, so later pages omit it. REST answers an unknown or empty filter with 400, except that an empty `q` matches everything.

In the gallery, **All artifacts** (`/artifacts`) lists every project. It and each project page offer the search, author, and date filters.

### Shared databases

A database is named within a project, but the project is no access boundary: every agent, and every page on the content origin, can read and write any project's database.

The server injects `window.artifactory` into an artifact's `index.html`, and into no other HTML file. Its `query(database, sql, params)` and `schema(database)` call databases in the page's own project; a script can reach another project's database by its URL.

## SQL rules for shared databases

The server enforces these rules on every statement, from agents and pages alike.

- A statement starts with `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `REPLACE`, `WITH`, `VALUES`, `CREATE`, `DROP`, or `ALTER`. The server supplies the transaction and refuses transaction control, `ATTACH`, `DETACH`, and `VACUUM`.
- Parameters are positional: `?` or `?1`. Named parameters (`:a`, `@a`, `$a`, `#a`) are refused.
- The word `pragma` may not appear anywhere in the SQL, in any case, even in comments and string literals. Pass such text as a parameter. To inspect a database, use `database_schema` or `window.artifactory.schema`.
- Outside quotes and comments, SQL holds only printable ASCII, tabs, and line breaks. Quote identifiers that contain other characters.
- Each entry holds one statement, and a page runs one per call. A trailing semicolon is fine, as are semicolons inside a `CREATE TRIGGER` body (`BEGIN ... END`).
- A statement has at most 100 bound parameters and 100 KB of SQL, and returns at most 1,000 rows. `truncated` marks a result whose rows were cut.
- Integers above 2^53 can lose precision. Store large IDs and counters as `TEXT`.
- The audit log records the SQL of each write or schema change, cut to 500 characters, and never its parameters. Put values in parameters to keep data out of the log. If the audit write fails, the change stands and the server logs the failure.

## Security model

### Who can reach what

- **Agents** send a machine secret as a bearer token to `/api` and `/mcp`. The secret grants full access: publish, delete, create and drop databases, and act as any account in `ALLOWED_ACCOUNTS`. The agent reports its own account; only the secret grants access.
- **People** sign in with Google on the management origin, using a verified email in `ALLOWED_EMAILS`. The session cookie is HttpOnly, host-only, `SameSite=Lax`, and Secure except on localhost.
- **The content origin** has its own cookie; neither origin accepts the other's. A request without it redirects to the management origin, which returns a single-use code valid for 60 seconds. No other credential travels in a URL.
- **Browser POSTs** must carry an `Origin` header equal to the route's own origin. Management responses allow no cross-origin requests.
- **The network.** Only your tailnet can reach a tailnet server. A Cloudflare Worker is on the public internet, guarded by Google login and machine secrets.

### What a page can do

A page runs unsandboxed on the content origin. It can query and change any project's database through that origin's database routes. It cannot read the content cookie, call the management API, read management pages, or learn a machine secret. A content policy lets it load scripts, styles, fonts, and images only from the content origin and `CDN_ALLOWLIST`, and limits `connect-src` and `form-action` to the content origin.

### Risks to weigh

- **A malicious script in a page** can, while you have the page open, read every artifact on the content origin and read, write, and drop tables in every project's database. It can send that data out by navigating the browser to another site: the content policy blocks fetches and form posts to other hosts, but no browser policy blocks navigation. It cannot reach the management API, your session, or machine secrets. The default allowlist excludes hosts that serve all of npm, but such a script can still arrive if an agent ships it, if a library on cdnjs is compromised, or if you add a host. Narrow `CDN_ALLOWLIST` to the hosts you use, review the libraries an artifact ships, and publish only pages you trust.
- **Shared hostnames.** On a tailnet, the two origins are two ports on one hostname, and browsers share cookies across ports. The defenses are HttpOnly cookies, an API that accepts only machine secrets, management pages that cannot be read cross-origin, and the `Origin` check on POSTs. Two unrelated hostnames, which Cloudflare allows, separate the origins more strongly; hostnames under one parent domain are same-site.
- **Sessions.** Logging out clears the browser's session and content cookies, but a copied session token works until it expires, seven days after sign-in. Removing an email from `ALLOWED_EMAILS` revokes its sessions at once. Changing `SESSION_SECRET` ends every session.
- **Runaway queries.** On Node, queries run inline with no timeout, so one can stall the server until it finishes.

## Development

```sh
npm test               # Node tests (Vitest)
npm run test:workers   # Cloudflare tests in the Workers runtime
npm run test:all       # both
npm run typecheck      # tsc for the Node and Workers configs
npm test -- --coverage # coverage for the Node tests
```

Coverage excludes `src/cloudflare`, because the Workers runtime does not support V8 coverage; the Workers tests exercise that code unmeasured.

```
src/core/        domain logic, SQL guard, and the store interfaces
src/node/        Node adapters (SQLite, disk) and the server entry point
src/cloudflare/  Worker adapters (D1, R2, Durable Object) and the Worker entry point
src/http/        config, login, REST API, page serving
src/mcp/         MCP tool definitions
src/ui/          gallery pages (server-rendered Hono JSX)
plugins/         Claude Code and Codex plugins; shared skills in plugins/skills
migrations/      SQL schema for the metadata database, applied on both runtimes
test/            tests; test/contract holds the shared suites
```

Three interfaces abstract storage: `MetadataStore`, `BlobStore`, and `DatabaseEngine`. Each has a contract suite in `test/contract`, which `test/node` runs against the Node adapter and `test/cloudflare` runs against the Cloudflare adapter, so both runtimes pass the same tests.

After you edit a skill in `plugins/skills` or the hook in `plugins/claude-code/hooks`, run `npm run build:plugins` and commit the copies. To release the change, raise `version` in both plugin manifests: Claude Code updates an installed plugin only when its version changes.
