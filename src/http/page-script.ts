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
    "object-src 'none'",
    "webrtc 'block'",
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

const LEADING_DOCTYPE = /^\uFEFF?\s*<!doctype[^>]*>/i;
/** Matches a comment (unterminated runs to the end) or an opening head tag, so a head inside a comment is skipped. */
const COMMENT_OR_HEAD = /<!--[\s\S]*?(?:-->|$)|<head(?:\s[^>]*)?>/gi;

/** The index just after the first opening head tag outside a comment, or after a leading doctype, or 0. */
function scriptPosition(html: string): number {
  for (const match of html.matchAll(COMMENT_OR_HEAD)) {
    if (!match[0].startsWith('<!--')) return match.index + match[0].length;
  }
  return LEADING_DOCTYPE.exec(html)?.[0].length ?? 0;
}

/** Puts `<script>` right after the opening head tag, else after a leading doctype, else at the start. */
export function injectScript(html: string, project: string, artifactId: string): string {
  const element = `<script>${pageScript(project, artifactId)}</script>`;
  const at = scriptPosition(html);
  return html.slice(0, at) + element + html.slice(at);
}
