# Artifactory

Artifactory is a self-hosted server that publishes HTML artifacts and hosts shared SQLite databases for your coding agents. Every Claude Code or Codex account, on every machine, publishes to the same place; artifacts are grouped by project, and each version records the account, machine, and directory that made it. The server runs on Node (locally or on a tailnet server) and on Cloudflare Workers from one codebase, and it is written in TypeScript on Hono.

## Quick start

This section runs Artifactory on your machine with mock login, which signs you in without Google.

1. Install dependencies. Node 22 or later is required.

   ```sh
   npm install
   ```

2. Copy the example settings.

   ```sh
   cp .env.example .env
   ```

3. Edit `.env`. Set `ALLOWED_EMAILS` and `ALLOWED_ACCOUNTS` to your email. The example leaves `SESSION_SECRET` and `MACHINE_SECRETS` empty, and the server refuses to start until you set them. Generate each secret with `openssl rand -base64 32`, then set `SESSION_SECRET=<secret>` and `MACHINE_SECRETS=laptop:<another secret>`. Leave `AUTH_MODE=mock`, `BASE_URL`, and `CONTENT_URL` as they are.

4. Start the server.

   ```sh
   npm run dev
   ```

   It prints the two addresses it listens on: the management app on port 8787 and the content app on port 8788.

5. Open `http://localhost:8787`. The mock form shows one button per address in `ALLOWED_EMAILS`. Click yours.

6. Publish an artifact through the REST API. Put the secret from your `MACHINE_SECRETS` entry (the part after the colon) in `ARTIFACTORY_SECRET`, and use an address from `ALLOWED_ACCOUNTS` as the account. The command passes the header to curl on stdin, so the secret never appears in a process argument.

   ```sh
   export ARTIFACTORY_SECRET=<your machine secret>
   printf 'Authorization: Bearer %s\n' "$ARTIFACTORY_SECRET" | curl -sS -X POST http://localhost:8787/api/artifacts \
     -H @- \
     -H "X-Artifactory-Account: you@example.com" \
     -H "Content-Type: application/json" \
     -d '{"project":"demo","create_project":true,"title":"Hello","files":[{"path":"index.html","content":"<h1>Hello</h1>"}]}'
   ```

7. Open the `url` in the response, for example `http://127.0.0.1:8788/a/<id>/`. Your browser passes through the management app to collect a sign-in code, then shows the page. The gallery at `http://localhost:8787` lists the project and artifact.

Mock login works only when `BASE_URL` is `localhost` or `127.0.0.1` and `HOST` is a loopback address. The server refuses to start otherwise.

## Settings

Artifactory reads these settings from environment variables on Node and from Wrangler vars and secrets on Cloudflare. Node reads `.env` through `npm start` and `npm run dev`. The server fails at startup, and names the setting, when a required value is missing or invalid. It never prints a secret.

| Name | Required or default | What it does |
|---|---|---|
| `BASE_URL` | Required | Public origin of the management app: login, gallery, REST API, and MCP. A trailing slash is fine; a path, query, fragment, or credentials is rejected. It must use `https` unless its host is `localhost` or `127.0.0.1`. |
| `CONTENT_URL` | Required | Public origin of the content app, which serves artifact pages. The same rules as `BASE_URL` apply. It must differ from `BASE_URL` in origin. On Cloudflare it must also differ in hostname. |
| `AUTH_MODE` | `google` | `google` or `mock`. Mock works only when `BASE_URL` is `localhost` or `127.0.0.1`. |
| `GOOGLE_CLIENT_ID` | Required when `AUTH_MODE=google` | Google OAuth client ID. |
| `GOOGLE_CLIENT_SECRET` | Required when `AUTH_MODE=google` | Google OAuth client secret. |
| `ALLOWED_EMAILS` | Required | Comma-separated emails that may sign in to the gallery and view pages. Matching ignores case. |
| `ALLOWED_ACCOUNTS` | Required | Comma-separated accounts that machines may act for. An agent names its account on every call. |
| `SESSION_SECRET` | Required, 32 characters or more | Key that signs session cookies and sign-in codes. A value containing `change-me` or `example`, in any case, is rejected. |
| `MACHINE_SECRETS` | Required | Comma-separated `name:secret` pairs, one per machine. Each secret has 32 characters or more, and names and secrets must be unique. A secret cannot contain a comma, and a secret containing `change-me` or `example` is rejected. |
| `CDN_ALLOWLIST` | `cdnjs.cloudflare.com`, `fonts.googleapis.com`, `fonts.gstatic.com` | Comma-separated hosts that pages may load scripts, styles, fonts, and images from. Setting it replaces the whole default list. The default leaves out hosts that serve all of npm (jsDelivr, unpkg, esm.sh); agents ship those libraries as files in the artifact. Each entry must be a host name, optionally starting with `*.`; anything else stops startup. |
| `DATA_DIR` | Node only; required | Directory for the metadata database, artifact files, and shared databases. The server creates it. |
| `HOST` | Node only; `127.0.0.1` | Address both listeners bind to. |
| `PORT` | Node only; `8787` | Port of the management app. |
| `CONTENT_PORT` | Node only; `8788` | Port of the content app. |

`.env.example` sets `DATA_DIR=./data`, and `.gitignore` excludes `data/`.

## Real Google login on localhost

This section replaces mock login with your own Google account on `localhost`.

1. In Google Cloud Console, open APIs & Services, then Credentials, and create an OAuth client ID of type Web application. Configure the OAuth consent screen first if Google asks.
2. Add `http://localhost:8787/auth/callback` as an authorized redirect URI. The path is `/auth/callback` on `BASE_URL`; the default management port is 8787.
3. In `.env`, set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` to the client's values, and set `AUTH_MODE=google`.
4. Set `ALLOWED_EMAILS` to the Google accounts that may sign in. Google must report the address as verified, and it must be on the list; any other account sees "This Google account is not allowed."
5. Restart `npm run dev` and open `http://localhost:8787`. Google asks for the `openid` and `email` scopes.

## Run on a tailnet server

This section runs the Node server on a machine in your tailnet and publishes both ports over HTTPS with `tailscale serve`.

1. Install the project on the server and create `.env` from `.env.example`.
2. Set the Node settings:
   - `DATA_DIR` to a persistent directory, such as `/var/lib/artifactory`.
   - `HOST=127.0.0.1`. `tailscale serve` runs on the same machine and proxies to loopback, so the listeners need no other address. Set `HOST` to another address only when a proxy on a different host must reach the server.
   - `PORT=8787` and `CONTENT_PORT=8788`, or any two free ports.
3. Publish each port over HTTPS. The first command serves the management app on port 443; the second serves the content app on port 8443.

   ```sh
   tailscale serve --bg --https=443 http://127.0.0.1:8787
   tailscale serve --bg --https=8443 http://127.0.0.1:8788
   tailscale serve status
   ```

   The form comes from `tailscale serve --help`: `--https` sets the public port and the last argument is the local target. Not run here. Tailscale's documentation limits serve to ports 443, 8443, and 10000; that limit is unverified.

4. Set the two public addresses in `.env`. Use your machine's tailnet name:

   ```
   BASE_URL=https://server.your-tailnet.ts.net
   CONTENT_URL=https://server.your-tailnet.ts.net:8443
   ```

   The two origins share a hostname and differ by port, which the server accepts.
5. Set `AUTH_MODE=google`, add `https://server.your-tailnet.ts.net/auth/callback` as a redirect URI on the Google OAuth client, and set the credentials as in the previous section. Google login with a `ts.net` redirect URI is untested.
6. Start the server with `npm start`, under a service manager if you want it to restart.

Mock login does not work here. The server refuses `AUTH_MODE=mock` with a non-loopback `HOST`, and it also refuses it when `BASE_URL` is not `localhost` or `127.0.0.1`.

## Deploy to Cloudflare

This section deploys the Worker with a D1 database, an R2 bucket, and one Durable Object class for shared databases. It needs two hostnames in zones on your Cloudflare account.

The commands in this section were not run here, and the `routes` entry was not tested; check them against the current Wrangler docs before relying on them. Local Worker tests and `wrangler d1 migrations apply --local` did run.

1. Create the D1 database and the R2 bucket:

   ```sh
   npx wrangler d1 create artifactory
   npx wrangler r2 bucket create artifactory-blobs
   ```

2. In `wrangler.jsonc`, replace the placeholder `database_id` with the ID that `d1 create` printed. Keep or change `bucket_name`. Replace the placeholders in `vars`: `BASE_URL`, `CONTENT_URL`, `GOOGLE_CLIENT_ID`, `ALLOWED_EMAILS`, and `ALLOWED_ACCOUNTS`. `BASE_URL` and `CONTENT_URL` must use different hostnames, because the Worker routes by hostname.
3. Apply the migrations to the remote database:

   ```sh
   npx wrangler d1 migrations apply artifactory --remote
   ```

4. Set the three secrets. Wrangler prompts for each value.

   ```sh
   npx wrangler secret put SESSION_SECRET
   npx wrangler secret put MACHINE_SECRETS
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   ```

5. Bind the two hostnames. Add custom domains to `wrangler.jsonc`, using the hostnames from `BASE_URL` and `CONTENT_URL`:

   ```jsonc
   "routes": [
     { "pattern": "artifactory.example.com", "custom_domain": true },
     { "pattern": "artifacts.example.net", "custom_domain": true }
   ]
   ```

6. Add `https://<BASE_URL hostname>/auth/callback` as a redirect URI on the Google OAuth client.
7. Deploy:

   ```sh
   npx wrangler deploy
   ```

   The first deploy also creates the `SharedDatabase` Durable Object class from the `v1` migration in `wrangler.jsonc`.

`wrangler.jsonc` as committed has no `routes`, so a deploy without step 5 is reachable on no hostname. `workers_dev` and `preview_urls` are `false` in `wrangler.jsonc`. Both would publish the Worker on extra `workers.dev` hostnames; with them off, the Worker answers only on the two hostnames you bind. The Worker also checks the hostname of every request. It sends the `BASE_URL` hostname to the management app, the `CONTENT_URL` hostname to the content app, and answers any other hostname with 404. If the settings are missing or invalid, the Worker answers 500 with a fixed message and logs the cause; read it with `npx wrangler tail`.

To run the Worker locally, copy `.dev.vars.example` to `.dev.vars`, apply the migrations with `npx wrangler d1 migrations apply artifactory --local`, and run `npm run dev:worker`.

## Connect your agents

This section sets up each machine that runs an agent. A machine needs a secret from `MACHINE_SECRETS` and the plugin for each agent. Codex also needs one `codex mcp add` command.

Verified: `claude plugin validate` passes for the Claude Code plugin and the marketplace, and Codex 0.159.2 installs and enables the Codex plugin from a local copy and lists its two skills. Not run here: the `claude plugin marketplace add`, `claude plugin install`, `codex plugin marketplace add`, and `codex plugin add` commands below, a Git URL as the source, the hooks firing in either agent, and a live MCP call from either agent.

1. Set two environment variables in the shell profile of each machine. Use the management address as the URL and that machine's own secret. They belong to the machine, not to an account.

   ```sh
   export ARTIFACTORY_URL=https://server.your-tailnet.ts.net
   export ARTIFACTORY_SECRET=<this machine's secret>
   ```

2. Claude Code: add the marketplace and install the plugin. The source is the path to a checkout of this repository.

   ```sh
   claude plugin marketplace add /path/to/artifactory
   claude plugin install artifactory@artifactory
   ```

   The plugin registers the MCP server at `${ARTIFACTORY_URL}/mcp` with your secret as a bearer token, installs the two skills, and installs a `PreToolUse` hook.

3. Codex: add the marketplace, install the plugin for its skills and hook, and register the server once. Codex does not expand environment variables in a plugin's server URL, so the plugin cannot supply it.

   ```sh
   codex plugin marketplace add /path/to/artifactory
   codex plugin add artifactory@artifactory
   codex mcp add artifactory --url "$ARTIFACTORY_URL/mcp" --bearer-token-env-var ARTIFACTORY_SECRET
   ```

**Project file.** `.artifactory.json` in the project root names the project:

```json
{ "project": "symbiotico" }
```

The root is the git top-level directory, or the working directory outside a repository. Commit the file so every machine and worktree agrees. In Claude Code, the hook creates the file before the first Artifactory tool call if it is missing. It names the project after the main checkout's directory (a worktree takes its repository's name) and tells the agent to check `project_list` and correct the name if the project exists under another one. The Codex plugin ships the same hook, but Codex runs it only after you trust the plugin's hooks. Whenever the file is missing, the skill tells the agent to create it. The server refuses to publish to an unknown project unless the call passes `create_project: true`.

**Account.** Every call carries `account`, the email of the account logged in to the agent. The skill has Claude Code read it from `claude auth status`, so it follows `/login`. The address must be in `ALLOWED_ACCOUNTS`.

## How agents use it

This section lists the MCP tools and points to the skills that teach agents to use them. Pages cannot load libraries from jsDelivr, unpkg, or esm.sh; the `artifactory` skill tells agents to download a pinned library into a `vendor/` folder and publish it with the artifact through the curl upload. Every tool takes `account`. Tools that write also take `hostname` and `directory`.

| Tool | Purpose |
|---|---|
| `artifact_publish` | Create an artifact, or publish a new version of one, from a list of files. Pass `artifact_id` and `base_version` to update. |
| `artifact_edit` | Replace exact text in one file and publish the result as a new version. |
| `artifact_read` | Read an artifact's metadata, URL, file list, and the text of the files you name. |
| `artifact_list` | List or search artifacts, most recently updated first, with their URLs, current versions, and last authors. It leaves out file lists; `artifact_read` returns them. |
| `artifact_versions` | List every version with its account, machine, label, and time. |
| `artifact_delete` | Delete an artifact and all its versions. |
| `project_list` | List projects. |
| `database_create` | Create an empty SQLite database in a project. |
| `database_list` | List a project's databases. |
| `database_drop` | Delete a database and its data. |
| `database_query` | Run a list of SQL statements in order, in one transaction. |
| `database_schema` | Show a database's tables, columns, and indexes. |

`artifact_list` and `GET /api/artifacts` take the same optional filters, and an artifact must meet all of them:

- `project`: a project slug.
- `q`: up to 10 words and 200 characters. Each word must appear in the title or description. Letter case is ignored for ASCII letters only.
- `author`: the account that published the current version.
- `updated_since` (inclusive) and `updated_before` (exclusive): a date, read as midnight UTC, or an ISO 8601 time with a zone.
- `limit`: artifacts per page, 1 to 200; the default is 50.
- `cursor`: the `nextCursor` of the previous page.

Both return `{ artifacts, nextCursor }`, which REST wraps in its usual `data` field. `nextCursor` is `null` on the last page. An artifact that is updated while you page moves to the front, so later pages leave it out. The REST route refuses an unknown or empty filter with a 400, except that an empty `q` matches everything. In the gallery, **All artifacts** (`/artifacts`) lists every project, and it and each project page have the same filters.

An update that names a stale `base_version` fails with a conflict that names the current version and its author; the agent reads, merges, and publishes again. Files are limited to 10 MB each and 50 MB per publish. A title is limited to 200 characters, a description to 2,000, and a label to 100. A file cannot be named `v` or sit under `v/`, because the version route `/a/<id>/v/<n>/` would shadow it. For large or binary files, the skill uses the REST upload at `/api/artifacts/upload`.

A shared database is named within a project, but the project is not an access boundary: every agent, and every page on the content origin, whatever its project, can read and write any project's database. The server injects `window.artifactory` into an artifact's `index.html` only, not into other HTML files, with `query(database, sql, params)` and `schema(database)`; it calls databases in the page's own project, and a script can call another project's database by its URL. The `artifactory` skill covers publishing, updating, and conflicts. The `artifactory-database` skill covers databases and `window.artifactory`. Both are in `plugins/skills/`.

## SQL rules for shared databases

This section lists what the server enforces on every statement, whether it comes from an agent or a page.

- A statement starts with `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `REPLACE`, `WITH`, `VALUES`, `CREATE`, `DROP`, or `ALTER`. Transaction control, `ATTACH`, `DETACH`, and `VACUUM` are refused. The server supplies the transaction.
- Parameters are positional: `?` or `?1`. Named parameters (`:a`, `@a`, `$a`, `#a`) are refused.
- The word `pragma` may not appear anywhere in the SQL text, in any letter case, comments and string literals included. Pass such text as a parameter. Use `database_schema` or `window.artifactory.schema` for introspection.
- Outside quotes and comments, SQL contains only printable ASCII, tabs, and line breaks. Quote identifiers that contain other characters.
- Each entry holds one statement. A trailing semicolon is fine. A `CREATE TRIGGER` may contain semicolons inside its `BEGIN ... END` body.
- A statement has at most 100 bound parameters and 100 KB of SQL, and returns at most 1,000 rows. A result sets `truncated` when rows were cut. A page runs one statement per call.
- Integers above 2^53 can lose precision, so store large IDs and counters as `TEXT`.
- Each write or schema change is recorded in the audit log with its SQL text, cut to 500 characters, and never with its parameters. Put values in parameters so the log holds no data. If the audit write itself fails, the change still stands and the server logs the failure.

## Security model

This section states who can reach what and the limits you decide on.

**Who can reach what.**

- Agents authenticate with a machine secret as a bearer token on `/api` and `/mcp`. A secret grants full access: publish, delete, create and drop databases, and act as any account in `ALLOWED_ACCOUNTS`. The account on each version is reported by the agent; the secret is what grants access.
- People sign in with Google on the management origin. The email must be verified and on `ALLOWED_EMAILS`. The session cookie is HttpOnly, host-only, `SameSite=Lax`, and Secure except on localhost.
- The content origin has its own cookie, which the management origin does not accept, and the reverse. A request without it redirects to the management origin, which returns a single-use code valid for 60 seconds. No other credential travels in a URL.
- Browser POSTs check that the `Origin` header equals the route's own origin. Management responses allow no cross-origin requests.
- A tailnet server is reachable only from your tailnet. A Cloudflare Worker is on the public internet, so there access rests on Google login and machine secrets.

**What a page can and cannot do.** A page runs unsandboxed on the content origin. It cannot read the content cookie (HttpOnly), call the management API, read management pages, or learn a machine secret. It can query and change any database of any project through the content origin's database routes, which `window.artifactory` calls for the page's own project. A content policy limits what pages load: scripts, styles, fonts, and images come only from the content origin and `CDN_ALLOWLIST`, and `connect-src` and `form-action` allow only the content origin.

**Limits you decide on.**

- A script in a page can, while you have the page open, read every artifact on the content origin and read, write, and drop tables in every project's database. That script may come from a malicious page. The default allowlist no longer includes hosts that serve all of npm, but a script can still reach a page if an agent ships it in the artifact, if a library on cdnjs is compromised, or if you add a host with `CDN_ALLOWLIST`. It can send that data out by navigating the browser to another site. The content policy blocks fetches and form posts to other hosts, but no browser policy blocks navigation. Such a script cannot reach the management API, your session, or machine secrets. Narrow `CDN_ALLOWLIST` to the hosts you use, review the libraries an artifact ships, and publish only pages you trust.
- On a tailnet, the two origins are two ports on one hostname, and browsers share cookies across ports. The cookies are HttpOnly, the API accepts only machine secrets, management pages cannot be read cross-origin, and POSTs check the `Origin` header. Two unrelated hostnames, which Cloudflare allows, separate the origins more strongly. Hostnames that share a parent domain are same-site.
- Logging out clears the browser's session and content cookies. A copied session token stays valid until it expires, seven days after sign-in. Removing an email from `ALLOWED_EMAILS` revokes its sessions at once. Changing `SESSION_SECRET` ends every session.
- Queries run inline on the Node server, with no timeout. A runaway query can stall the server until it finishes.

## Development

This section covers the test commands and the code layout.

```sh
npm test               # Node tests (Vitest)
npm run test:workers   # Cloudflare tests in the Workers runtime
npm run test:all       # both
npm run typecheck      # tsc for the Node and Workers configs
npm test -- --coverage # coverage for the Node tests
```

The Workers runtime does not support V8 coverage, so the coverage figure covers the Node tests only. It excludes `src/cloudflare`, which the Workers tests exercise without coverage measurement.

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

The three storage interfaces are `MetadataStore`, `BlobStore`, and `DatabaseEngine`. A contract suite in `test/contract` describes each one's behavior as a function. `test/node` runs it against the Node adapter, and `test/cloudflare` runs the same function against the Cloudflare adapter under the Workers test pool, so both runtimes pass the same tests.

After you edit a skill or the hook in `plugins/skills` or `plugins/claude-code/hooks`, run `npm run build:plugins` and commit the copies it writes into both plugins.
