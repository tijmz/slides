// Tag vocabulary, reading tags from Obsidian notes, and the landing page template.
//
// Decks are tagged in their note's frontmatter with nested tags, e.g.
//   tags:
//     - topic/genai
//     - type/workshop
//     - project/vlt
// Add new values here; anything else is reported as unknown and left off the page.

import fs from 'node:fs';

export const FACETS = [
  {
    key: 'topic',
    label: 'Topic',
    max: 2,
    values: { genai: 'GenAI', assessment: 'Assessment', assurance: 'Assurance', curriculum: 'Curriculum', learning: 'Learning' },
  },
  {
    key: 'type',
    label: 'Type',
    min: 1,
    max: 1,
    values: { talk: 'Talk', lecture: 'Lecture', workshop: 'Workshop', meeting: 'Meeting' },
  },
  {
    key: 'project',
    label: 'Project',
    values: { vlt: 'VLT', an: 'AN' },
    long: { vlt: 'Visible Learning Trajectories', an: 'Assessment Network' },
  },
];

// Facet tags (topic/..., type/..., project/...) listed in a note's frontmatter.
export function readNoteTags(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  const front = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1];
  if (!front) return [];
  const block = front.match(/^tags[ \t]*:[ \t]*(.*(?:\r?\n[ \t]*-[ \t].*)*)/m)?.[1] ?? '';
  return block
    .split(/[\r\n,[\]]+/)
    .map((t) => t.replace(/^\s*-\s+/, '').trim().replace(/^["'#]+|["']+$/g, '').toLowerCase())
    .filter((t) => FACETS.some((f) => t.startsWith(`${f.key}/`)));
}

// Splits tags into known ones and human-readable problems.
export function validateTags(tags = []) {
  const valid = [];
  const warnings = [];
  for (const tag of tags) {
    const [key, value] = tag.split('/');
    const facet = FACETS.find((f) => f.key === key);
    if (facet && Object.hasOwn(facet.values, value)) valid.push(tag);
    else warnings.push(`unknown tag ${tag}`);
  }
  for (const f of FACETS) {
    const n = valid.filter((t) => t.startsWith(`${f.key}/`)).length;
    if (f.min && n < f.min) warnings.push(`no ${f.key}/ tag`);
    if (f.max && n > f.max) warnings.push(`${n} ${f.key}/ tags (at most ${f.max})`);
  }
  return { valid, warnings };
}

const escHtml = (s) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shortDate = (iso) => (iso ? `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}` : '');

// decks: [{ slug, title, added, tags }], already sorted newest first
export function renderIndex(decks) {
  const valuesOf = (d, key) =>
    validateTags(d.tags).valid.filter((t) => t.startsWith(`${key}/`)).map((t) => t.slice(key.length + 1));

  // only offer filters that at least one deck uses
  const filters = FACETS.map((f) => {
    const used = Object.keys(f.values).filter((v) => decks.some((d) => valuesOf(d, f.key).includes(v)));
    if (!used.length) return '';
    const buttons = ['', ...used]
      .map((v) => {
        const title = f.long?.[v] ? ` title="${escHtml(f.long[v])}"` : '';
        return `<button type="button" data-value="${v}" aria-pressed="${v ? 'false' : 'true'}"${title}>${v ? escHtml(f.values[v]) : 'All'}</button>`;
      })
      .join('');
    return `      <div class="row" role="group" aria-label="${f.label}" data-facet="${f.key}"><span class="row-label">${f.label}</span><div class="chips">${buttons}</div></div>`;
  })
    .filter(Boolean)
    .join('\n');

  const item = (d) => {
    const labels = [];
    const search = [d.title];
    const data = FACETS.map((f) => {
      const values = valuesOf(d, f.key);
      for (const v of values) {
        labels.push(f.values[v]);
        search.push(f.values[v], f.long?.[v] ?? '');
      }
      return ` data-${f.key}="${values.join(' ')}"`;
    }).join('');
    return `        <li${data} data-search="${escHtml(search.join(' ').trim())}"><a href="decks/${encodeURIComponent(d.slug)}/"><span class="title">${escHtml(d.title)}</span><time datetime="${escHtml(d.added)}">${shortDate(d.added)}</time><span class="tags">${escHtml(labels.join(' · '))}</span></a></li>`;
  };

  const years = [...new Set(decks.map((d) => d.added.slice(0, 4)))];
  const groups = years
    .map(
      (y) => `    <section>
      <h2>${y || 'Undated'}</h2>
      <ul>
${decks.filter((d) => d.added.slice(0, 4) === y).map(item).join('\n')}
      </ul>
    </section>`,
    )
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Slides</title>
  <style>
    :root { --bg:#fff; --fg:#1d1d1f; --muted:#6b6b72; --line:#e3e3e8; --accent:#2a5bd7; --on-accent:#fff; }
    @media (prefers-color-scheme: dark) { :root { --bg:#121214; --fg:#ececf0; --muted:#9a9aa3; --line:#2b2b31; --accent:#7ea2ff; --on-accent:#121214; } }
    * { box-sizing: border-box; }
    [hidden] { display:none !important; }
    body { margin:0; background:var(--bg); color:var(--fg); font:16px/1.5 system-ui, sans-serif; }
    main { max-width:42rem; margin:0 auto; padding:3rem 16px; }
    h1 { font-size:1.75rem; margin:0 0 1.25rem; }
    h2 { font-size:.85rem; font-weight:600; letter-spacing:.06em; color:var(--muted); margin:2rem 0 .4rem; }
    #controls { display:none; }
    .js #controls { display:block; }
    input[type=search] { width:100%; font:inherit; color:inherit; background:transparent; border:1px solid var(--line); border-radius:8px; padding:.55rem .75rem; margin-bottom:.9rem; }
    .row { display:flex; align-items:baseline; gap:.75rem; margin-bottom:.45rem; }
    .row-label { flex:0 0 4.2rem; color:var(--muted); font-size:.85rem; }
    .chips { display:flex; flex-wrap:wrap; gap:.4rem; }
    button { font:inherit; font-size:.85rem; color:inherit; background:transparent; border:1px solid var(--line); border-radius:999px; padding:.2rem .75rem; cursor:pointer; }
    button:hover { border-color:var(--accent); }
    button[aria-pressed=true] { background:var(--accent); border-color:var(--accent); color:var(--on-accent); }
    :focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
    .status { display:flex; justify-content:space-between; gap:1rem; margin-top:.9rem; color:var(--muted); font-size:.85rem; }
    #clear { border:0; padding:0; color:var(--accent); }
    ul { list-style:none; margin:0; padding:0; border-top:1px solid var(--line); }
    li { border-bottom:1px solid var(--line); }
    li a { display:grid; grid-template-columns:1fr auto; column-gap:1rem; padding:.75rem 0; color:var(--fg); text-decoration:none; }
    li a:hover .title { color:var(--accent); }
    time { color:var(--muted); font-variant-numeric:tabular-nums; white-space:nowrap; }
    .tags { grid-column:1 / -1; color:var(--muted); font-size:.82rem; }
    .tags:empty { display:none; }
  </style>
</head>
<body>
  <main>
    <h1>Slides</h1>
    <div id="controls">
      <input type="search" id="search" placeholder="Search titles and tags" aria-label="Search presentations">
${filters}
      <div class="status"><span id="count" aria-live="polite"></span><button type="button" id="clear" hidden>Clear filters</button></div>
    </div>
${groups}
    <p id="empty" hidden>No presentations match these filters.</p>
  </main>
  <script>
    (() => {
      const items = [...document.querySelectorAll('li')];
      const rows = [...document.querySelectorAll('.row')];
      const search = document.getElementById('search');
      const clear = document.getElementById('clear');
      const fold = (s) => s.toLowerCase().normalize('NFKD').replace(/[\\u0300-\\u036f]/g, '');
      const state = {};

      // filters live in the URL, e.g. ?topic=assessment&type=workshop, so views can be shared
      const readUrl = () => {
        const p = new URLSearchParams(location.search);
        for (const row of rows) {
          const want = p.get(row.dataset.facet) || '';
          const known = [...row.querySelectorAll('button')].some((b) => b.dataset.value === want);
          state[row.dataset.facet] = known ? want : '';
        }
        search.value = p.get('q') || '';
      };

      const apply = () => {
        const words = fold(search.value).split(/\\s+/).filter(Boolean);
        let shown = 0;
        for (const li of items) {
          const ok =
            rows.every((row) => {
              const key = row.dataset.facet;
              return !state[key] || li.getAttribute('data-' + key).split(' ').includes(state[key]);
            }) && words.every((w) => fold(li.dataset.search).includes(w));
          li.hidden = !ok;
          if (ok) shown++;
        }
        for (const row of rows) {
          for (const b of row.querySelectorAll('button')) {
            b.setAttribute('aria-pressed', String(b.dataset.value === state[row.dataset.facet]));
          }
        }
        for (const s of document.querySelectorAll('section')) s.hidden = !s.querySelector('li:not([hidden])');
        const filtered = words.length > 0 || Object.values(state).some(Boolean);
        document.getElementById('count').textContent =
          (filtered ? shown + ' of ' + items.length : items.length) + ' presentation' + (items.length === 1 ? '' : 's');
        document.getElementById('empty').hidden = shown > 0;
        clear.hidden = !filtered;

        const p = new URLSearchParams();
        for (const [k, v] of Object.entries(state)) if (v) p.set(k, v);
        if (search.value.trim()) p.set('q', search.value.trim());
        history.replaceState(null, '', location.pathname + (p.toString() ? '?' + p : ''));
      };

      for (const row of rows) {
        row.addEventListener('click', (e) => {
          const b = e.target.closest('button');
          if (!b) return;
          const key = row.dataset.facet;
          state[key] = state[key] === b.dataset.value ? '' : b.dataset.value;
          apply();
        });
      }
      search.addEventListener('input', apply);
      clear.addEventListener('click', () => {
        for (const k of Object.keys(state)) state[k] = '';
        search.value = '';
        apply();
      });

      document.documentElement.classList.add('js');
      readUrl();
      apply();
    })();
  </script>
</body>
</html>
`;
}
