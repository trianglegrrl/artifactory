/** The gallery stylesheet, inlined into every page. */
export const STYLE = `
:root{color-scheme:light dark;--bg:#fafaf9;--fg:#1c1917;--muted:#6b6560;--line:#e0dcd7;--accent:#1d4ed8;--danger:#b91c1c}
@media (prefers-color-scheme:dark){:root{--bg:#161412;--fg:#f0ece8;--muted:#a39d96;--line:#35302b;--accent:#7aa2ff;--danger:#f87171}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,sans-serif}
header{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;padding:12px 16px;border-bottom:1px solid var(--line)}
header a.brand{font-weight:600;color:var(--fg);text-decoration:none}
header form{display:inline;margin:0}
header nav{display:flex;align-items:baseline;gap:16px}
.who{display:flex;align-items:center;gap:12px;color:var(--muted);font-size:14px;overflow-wrap:anywhere}
main{max-width:860px;margin:0 auto;padding:16px}
h1{font-size:24px;margin:8px 0 16px}
h2{font-size:18px;margin:24px 0 8px}
a{color:var(--accent)}
ul.rows{list-style:none;margin:0;padding:0;border-top:1px solid var(--line)}
ul.rows li{display:flex;flex-wrap:wrap;gap:4px 16px;align-items:baseline;padding:10px 0;border-bottom:1px solid var(--line)}
ul.rows .main{flex:1 1 220px;overflow-wrap:anywhere}
.meta{color:var(--muted);font-size:14px}
.bar{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}
.actions{display:flex;gap:8px;align-items:center}
.actions form{margin:0}
button,a.button{font:inherit;font-size:14px;padding:4px 12px;border:1px solid var(--line);border-radius:6px;background:transparent;color:var(--fg);cursor:pointer;text-decoration:none}
button.danger{color:var(--danger);border-color:var(--danger)}
table{border-collapse:collapse;width:100%;margin:4px 0 16px}
th,td{text-align:left;padding:4px 12px 4px 0;border-bottom:1px solid var(--line);font-size:14px}
.actions details{position:relative}
.actions summary{cursor:pointer;font-size:14px;color:var(--danger)}
.actions details[open]{padding:8px;border:1px solid var(--line);border-radius:6px}
.empty{color:var(--muted)}
.error{color:var(--danger)}
.filters{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:end;margin:0 0 16px}
.filters label{display:flex;flex-direction:column;gap:2px;font-size:14px;color:var(--muted)}
.filters label.wide{flex:1 1 100%}
.filters input,.filters select{font:inherit;color:var(--fg);background:transparent;border:1px solid var(--line);border-radius:6px;padding:4px 8px;min-width:0;max-width:100%}
.filters select option{background:var(--bg)}
.filters a{font-size:14px;padding:5px 0}
.pager{display:flex;gap:16px;margin:12px 0}
`;
