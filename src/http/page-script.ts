/** Returns the Content-Security-Policy for artifact pages; each allowlisted CDN host becomes an `https://host` source. */
export function contentPolicy(cdnAllowlist: string[]): string {
  const cdn = cdnAllowlist.map((host) => ` https://${host}`).join('');
  return [
    "default-src 'self' data: blob:",
    `script-src 'self' 'unsafe-inline'${cdn}`,
    `style-src 'self' 'unsafe-inline'${cdn}`,
    `font-src 'self' data:${cdn}`,
    `img-src 'self' data: blob:${cdn}`,
    "connect-src 'self'",
    "form-action 'self'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

const SCRIPT_ESCAPES: Record<string, string> = {
  '<': '\\u003c', '>': '\\u003e', '&': '\\u0026', '\u2028': '\\u2028', '\u2029': '\\u2029',
};

/** JSON text that cannot close a script element or end a JavaScript line. */
function scriptLiteral(value: string): string {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (ch) => SCRIPT_ESCAPES[ch]!);
}

/** The inline script that defines `window.artifactory` for a page of `artifactId` in `project`. */
export function pageScript(project: string, artifactId: string): string {
  return `(function () {
  var project = ${scriptLiteral(project)};
  var artifactId = ${scriptLiteral(artifactId)};
  function dbUrl(database, action) {
    return '/p/' + encodeURIComponent(project) + '/db/' + encodeURIComponent(database) + '/' + action;
  }
  function call(url, init) {
    return fetch(url, Object.assign({ credentials: 'same-origin' }, init)).then(function (res) {
      return res.json().catch(function () {
        throw new Error('The server answered ' + res.status + ' without a JSON body.');
      }).then(function (body) {
        if (!body || body.success !== true) throw new Error((body && body.error) || ('The request failed with status ' + res.status + '.'));
        return body.data;
      });
    });
  }
  window.artifactory = Object.freeze({
    query: function (database, sql, params) {
      return call(dbUrl(database, 'query'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sql: sql, params: params || [], artifact_id: artifactId })
      });
    },
    schema: function (database) {
      return call(dbUrl(database, 'schema'), { method: 'GET' });
    }
  });
})();`;
}

/** Puts `<script>` right after the opening head tag, or at the start of the document when there is none. */
export function injectScript(html: string, project: string, artifactId: string): string {
  const element = `<script>${pageScript(project, artifactId)}</script>`;
  const head = /<head(?:\s[^>]*)?>/i.exec(html);
  if (!head) return element + html;
  const at = head.index + head[0].length;
  return html.slice(0, at) + element + html.slice(at);
}
