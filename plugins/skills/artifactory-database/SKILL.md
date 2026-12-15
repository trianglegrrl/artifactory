---
name: artifactory-database
description: Create and query shared SQLite databases on the team's Artifactory server, from the agent or from an artifact page. Use when a page needs data that people add to or change, when the user wants to store or look up shared records, or when the user mentions an Artifactory database.
---

# Artifactory databases

A database is named within a project, but the project is no access boundary: every account, and every artifact page on the server whatever its project, can read and write it. What you write, a page reads, and what a page writes, you read. Use the `artifactory` skill first to find `account`, `hostname`, `directory`, and the project slug from `.artifactory.json`; every call below passes `account`, and the writing calls (`database_create`, `database_query`, `database_drop`) also pass `hostname` and `directory`.

## Create a database, then read its schema

Database names use lowercase letters, digits, and underscores, and start with a letter. Call `database_list` first; create only when the database is missing.

```json
database_create { "account": "you@example.com", "hostname": "laptop", "directory": "/home/you/src/my-app",
                  "project": "my-app", "name": "tasks" }
```

Before you write any query against an existing database, call `database_schema` and use the table and column names it returns. Do not guess them.

```json
database_schema { "account": "you@example.com", "project": "my-app", "name": "tasks" }
```

## Run statements

`database_query` takes a list of statements. They run in order, in one transaction: if one fails, none of them take effect. Each entry holds exactly one statement.

```json
database_query {
  "account": "you@example.com", "hostname": "laptop", "directory": "/home/you/src/my-app",
  "project": "my-app", "name": "tasks",
  "statements": [
    { "sql": "CREATE TABLE IF NOT EXISTS task (id INTEGER PRIMARY KEY, title TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0)" },
    { "sql": "INSERT INTO task (title) VALUES (?), (?)", "params": ["Write report", "Review data"] },
    { "sql": "SELECT id, title, done FROM task WHERE done = ?", "params": [0] }
  ]
}
```

The result has one entry per statement: `{ columns, rows, rowsWritten, truncated }`. Rows are arrays in column order, and BLOB values come back as base64 strings.

## Rules the server enforces

- Use positional `?` parameters only. Named parameters (`:name`, `@name`, `$name`) are refused.
- A statement must start with SELECT, INSERT, UPDATE, DELETE, REPLACE, WITH, VALUES, CREATE, DROP, or ALTER. Transaction control, ATTACH, and VACUUM are refused.
- The word `pragma` may not appear anywhere in a statement, comments and string literals included. Use `database_schema` for introspection, and pass any text that contains the word as a parameter.
- Outside quotes, SQL must be plain ASCII. Quote identifiers that contain non-ASCII characters: `SELECT "prénom" FROM person`.
- Each statement may bind at most 100 parameters and be at most 100 KB. At most 1,000 rows come back per statement; `truncated: true` tells you rows were cut, so add `LIMIT` and `OFFSET` or a narrower `WHERE`.
- Integers above 2^53 (9,007,199,254,740,992) lose precision on some deployments. Store large IDs and counters as TEXT.
- Every write and schema change is recorded in an audit log with its SQL text. Put values in parameters, not in the SQL, so the log holds no data.

`database_drop` deletes a database and all its data. Use it only when the user asks.

## Query from an artifact page

An artifact's `index.html` gets `window.artifactory`; other HTML files in the artifact do not. It calls databases in the page's own project, with two functions:

- `await window.artifactory.query(database, sql, params)` runs one statement and returns `{ columns, rows, rowsWritten, truncated }`, with rows as arrays and BLOBs as base64 strings.
- `await window.artifactory.schema(database)` returns the tables, each with its columns and indexes.

Both reject with an `Error` whose message explains the failure; show it to the reader. The same rules apply as above.

Create the tables with `database_query` before you publish the page; the page itself only reads and writes rows:

```html
<ul id="list"></ul>
<form id="add"><input name="title" required><button>Add</button></form>
<script>
  async function load() {
    const { rows } = await window.artifactory.query('tasks', 'SELECT id, title FROM task WHERE done = ? ORDER BY id', [0]);
    document.getElementById('list').replaceChildren(...rows.map(([id, title]) => {
      const li = document.createElement('li'); li.textContent = title; return li;
    }));
  }
  document.getElementById('add').addEventListener('submit', async (e) => {
    e.preventDefault();
    await window.artifactory.query('tasks', 'INSERT INTO task (title) VALUES (?)', [e.target.title.value]);
    e.target.reset(); await load();
  });
  load();
</script>
```

Set text with `textContent`, never `innerHTML`: rows come from other people.
