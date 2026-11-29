#!/usr/bin/env node
// Add (or update) a Slides Extended export in this repo, sharing reveal.js assets.
//
//   node scripts/add-deck.mjs <export-folder> [--name slug] [--title "Title"]
//   (add --date YYYY-MM-DD to set the date shown in the index; on updates it otherwise stays as first added)
//   node scripts/add-deck.mjs --index        (only regenerate index.html)
//   node scripts/add-deck.mjs --check        (verify structure; exit 1 on problems)
//   node scripts/add-deck.mjs --migrate      (point all decks at the current shared version, prune the rest)
//   node scripts/add-deck.mjs --retag <vault> (re-read tags from the notes without re-exporting)
//
// Tags for the landing page come from the deck's note (see catalog.mjs). The note is looked
// up as "<vault>/Slide decks/<export name>.md"; pass --note "path/in/vault.md" if it lives
// elsewhere (remembered in deck.json).
//
// An export without dist/ and plugin/ (deck files only) is linked to the current
// shared version (decks/_shared/CURRENT); a full export with new plugin or theme
// files becomes the new current version.
//
// Layout produced:
//   decks/<slug>/              index.html, css/, images  (deck-specific)
//   decks/_shared/<hash>/      dist/ + plugin/           (shared, content-addressed)
//
// Exports with identical dist/ + plugin/ share one folder; a changed plugin or
// theme creates a new <hash> folder, so old decks keep the version they were
// exported with and never break.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readNoteTags, renderIndex, validateTags } from './catalog.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const decksDir = path.join(root, 'decks');
const sharedDir = path.join(decksDir, '_shared');
const SHARED_PARTS = ['dist', 'plugin'];

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (fs.statSync(p).isDirectory()) out.push(...walk(p)); // statSync follows symlinks
    else out.push(p);
  }
  return out.sort();
}

const currentFile = path.join(sharedDir, 'CURRENT');
const getCurrent = () => (fs.existsSync(currentFile) ? fs.readFileSync(currentFile, 'utf8').trim() : null);

function hashParts(exportDir) {
  const h = createHash('sha256');
  for (const part of SHARED_PARTS) {
    const base = path.join(exportDir, part);
    for (const f of walk(base)) {
      h.update(path.relative(exportDir, f).split(path.sep).join('/') + '\0');
      h.update(fs.readFileSync(f));
    }
  }
  return h.digest('hex').slice(0, 12);
}

const slugify = (s) =>
  s.toLowerCase().normalize('NFKD').replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, '');

function readMeta(deckPath) {
  const f = path.join(deckPath, 'deck.json');
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
}

// Tags from the note if it can be found, otherwise whatever the deck had before.
function noteTags(slug, vaultRoot, noteRel, previous) {
  const file = path.join(vaultRoot, noteRel);
  if (!fs.existsSync(file)) {
    console.warn(`WARNING   ${slug}: note not found (${noteRel}) - keeping previous tags`);
    return previous;
  }
  const { valid, warnings } = validateTags(readNoteTags(file));
  for (const w of warnings) console.warn(`WARNING   ${slug}: ${w}`);
  console.log(`tags      ${slug}: ${valid.join(', ') || '(none)'}`);
  return { note: noteRel, tags: valid };
}

function addDeck(exportDir, opts) {
  if (!fs.existsSync(path.join(exportDir, 'index.html'))) {
    throw new Error(`${exportDir} has no index.html - is this a Slides Extended export?`);
  }
  const slug = opts.name ?? slugify(path.basename(exportDir));
  const deckPath = path.join(decksDir, slug);

  // 1. shared assets. A full export (dist/ + plugin/ present) is hashed and added
  //    when this exact version is new. A partial export (deck files only) is linked
  //    to the current shared version.
  const present = SHARED_PARTS.filter((p) => fs.existsSync(path.join(exportDir, p)));
  if (present.length && present.length < SHARED_PARTS.length) {
    throw new Error(`Export has ${present.join(', ')}/ but not the rest of ${SHARED_PARTS.join(' + ')}/`);
  }
  let hash;
  let newShared = false;
  let fromCurrent = false;
  if (present.length) {
    hash = hashParts(exportDir);
    const target = path.join(sharedDir, hash);
    if (!fs.existsSync(target)) {
      for (const part of SHARED_PARTS) {
        fs.cpSync(path.join(exportDir, part), path.join(target, part), { recursive: true, dereference: true });
      }
      fs.writeFileSync(currentFile, hash + '\n');
      newShared = true;
    }
  } else {
    hash = getCurrent();
    if (!hash || !fs.existsSync(path.join(sharedDir, hash))) {
      throw new Error('No shared version available - add one full export (with dist/ and plugin/) first');
    }
    fromCurrent = true;
  }
  const target = path.join(sharedDir, hash);

  // 2. deck-specific files (everything except the shared parts)
  const prevMeta = readMeta(deckPath);
  fs.rmSync(deckPath, { recursive: true, force: true });
  fs.cpSync(exportDir, deckPath, {
    recursive: true,
    dereference: true,
    filter: (src) => {
      const rel = path.relative(exportDir, src).split(path.sep)[0];
      return !SHARED_PARTS.includes(rel);
    },
  });

  // 3. rewrite shared paths (read/write as latin1 so every byte round-trips unchanged)
  const htmlPath = path.join(deckPath, 'index.html');
  const original = fs.readFileSync(htmlPath, 'latin1');
  const re = /(["'])(dist|plugin)\//g;
  const rewritten = original.replace(re, `$1../_shared/${hash}/$2/`);
  const count = (original.match(re) ?? []).length;
  fs.writeFileSync(htmlPath, rewritten, 'latin1');

  // 3b. CSS files may use root-absolute urls (url(/plugin/...)); these break on a
  //     project Pages site, so point them at the shared copy (css lives in decks/<slug>/css/).
  for (const f of walk(deckPath).filter((f) => f.endsWith('.css'))) {
    const css = fs.readFileSync(f, 'latin1');
    const fixed = css.replace(/url\(\s*(["']?)\/(dist|plugin)\//g, (_, q, part) => {
      const up = path.relative(path.dirname(f), decksDir).split(path.sep).join('/');
      return `url(${q}${up}/_shared/${hash}/${part}/`;
    });
    if (fixed !== css) fs.writeFileSync(f, fixed, 'latin1');
  }

  // 3c. Obsidian embeds (e.g. PDFs in iframes) can point at the vault's ../Assets/ folder, which
  //     the export does not copy. Pull such files in from the vault (export/<deck>/../../Assets)
  //     into the deck's own Assets/ and point the reference there.
  const vaultAssets = [path.join(exportDir, '..', 'Assets'), path.join(exportDir, '..', '..', 'Assets')];
  const htmlNow = fs.readFileSync(htmlPath, 'latin1');
  const pulled = new Set();
  const unresolved = new Set();
  const fixedAssets = htmlNow.replace(/(["'])\.\.\/Assets\/([^"'#?]+)/g, (m, q, rel) => {
    // latin1 round-trip: re-decode the raw bytes to get the real filename
    const name = decodeURIComponent(Buffer.from(rel, 'latin1').toString('utf8'));
    const src = vaultAssets.map((d) => path.join(d, name)).find((f) => fs.existsSync(f));
    if (!src) {
      unresolved.add(name);
      return m;
    }
    fs.mkdirSync(path.join(deckPath, 'Assets'), { recursive: true });
    fs.copyFileSync(src, path.join(deckPath, 'Assets', name));
    pulled.add(name);
    return `${q}Assets/${rel}`;
  });
  if (fixedAssets !== htmlNow) fs.writeFileSync(htmlPath, fixedAssets, 'latin1');
  if (pulled.size) console.log(`assets    pulled from vault: ${[...pulled].join(', ')}`);
  if (unresolved.size) console.warn(`WARNING   not found in vault Assets: ${[...unresolved].join(', ')}`);

  // 4. sanity: every rewritten reference must exist
  const missing = [];
  for (const m of rewritten.matchAll(/["']\.\.\/_shared\/[0-9a-f]+\/((?:dist|plugin)\/[^"'?#]+)/g)) {
    if (!fs.existsSync(path.join(target, m[1]))) missing.push(m[1]);
  }

  // 5. metadata
  const htmlTitle = original.match(/<title>([^<]*)<\/title>/)?.[1]?.trim();
  const exportMeta = readMeta(exportDir); // optional deck.json shipped with the export
  const meta = {
    title: opts.title ?? exportMeta.title ?? prevMeta.title ?? (htmlTitle || path.basename(exportDir)),
    added: opts.date ?? prevMeta.added ?? new Date().toISOString().slice(0, 10),
    shared: hash,
    ...noteTags(
      slug,
      path.resolve(exportDir, '..', '..'), // export folders live in <vault>/export/<deck>/
      opts.note ?? prevMeta.note ?? `Slide decks/${path.basename(exportDir)}.md`,
      prevMeta.tags ? { note: prevMeta.note, tags: prevMeta.tags } : {},
    ),
  };
  fs.writeFileSync(path.join(deckPath, 'deck.json'), JSON.stringify(meta, null, 2) + '\n');

  console.log(`deck      ${slug}  ("${meta.title}")`);
  console.log(
    `shared    ${hash}  ${newShared ? 'NEW copy' : fromCurrent ? 'current version (partial export)' : 'reused existing'}`,
  );
  console.log(`rewrote   ${count} path references`);
  if (missing.length) console.warn(`WARNING   missing in shared: ${[...new Set(missing)].join(', ')}`);
}

function pruneShared() {
  if (!fs.existsSync(sharedDir)) return;
  const used = new Set([getCurrent()]);
  for (const d of fs.readdirSync(decksDir, { withFileTypes: true })) {
    if (d.isDirectory() && d.name !== '_shared') used.add(readMeta(path.join(decksDir, d.name)).shared);
  }
  for (const h of fs.readdirSync(sharedDir)) {
    if (h !== 'CURRENT' && !used.has(h)) {
      fs.rmSync(path.join(sharedDir, h), { recursive: true, force: true });
      console.log(`pruned    unused shared/${h}`);
    }
  }
}

function writeIndex() {
  const decks = fs
    .readdirSync(decksDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name !== '_shared' && fs.existsSync(path.join(decksDir, d.name, 'index.html')))
    .map((d) => ({ slug: d.name, ...readMeta(path.join(decksDir, d.name)) }))
    .map((d) => ({ ...d, title: d.title || d.slug, added: d.added || '' }))
    .sort((a, b) => b.added.localeCompare(a.added) || a.title.localeCompare(b.title));

  const html = renderIndex(decks);
  fs.writeFileSync(path.join(root, 'index.html'), html);
  console.log(`index     ${decks.length} deck(s) listed`);
}

// Point every deck at the current shared version (rewrites html/css references and deck.json).
function migrateAll() {
  const target = getCurrent();
  if (!target || !fs.existsSync(path.join(sharedDir, target))) throw new Error('No current shared version');
  const decks = fs
    .readdirSync(decksDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name !== '_shared');
  for (const d of decks) {
    const dir = path.join(decksDir, d.name);
    const meta = readMeta(dir);
    if (!meta.shared || meta.shared === target) continue;
    const from = `_shared/${meta.shared}/`;
    const to = `_shared/${target}/`;
    let n = 0;
    for (const f of walk(dir).filter((f) => /\.(html|css)$/.test(f))) {
      const text = fs.readFileSync(f, 'latin1');
      const next = text.split(from).join(to);
      if (next !== text) {
        n += text.split(from).length - 1;
        fs.writeFileSync(f, next, 'latin1');
      }
    }
    fs.writeFileSync(path.join(dir, 'deck.json'), JSON.stringify({ ...meta, shared: target }, null, 2) + '\n');
    console.log(`migrated  ${d.name}: ${meta.shared} -> ${target} (${n} references)`);
  }
}

// Refresh every deck's tags from the Obsidian vault.
function retagAll(vaultRoot) {
  for (const d of fs.readdirSync(decksDir, { withFileTypes: true })) {
    if (!d.isDirectory() || d.name === '_shared') continue;
    const dir = path.join(decksDir, d.name);
    const meta = readMeta(dir);
    const found = noteTags(d.name, vaultRoot, meta.note ?? `Slide decks/${meta.title}.md`, {});
    fs.writeFileSync(path.join(dir, 'deck.json'), JSON.stringify({ ...meta, ...found }, null, 2) + '\n');
  }
}

// Verify the repo structure; returns the number of problems found.
function checkAll() {
  const problems = [];
  const isLocal = (r) => r && !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(r);
  const decks = fs
    .readdirSync(decksDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name !== '_shared');
  const current = getCurrent();
  if (decks.length && (!current || !fs.existsSync(path.join(sharedDir, current)))) {
    problems.push(`_shared/CURRENT missing or points to a nonexistent version (${current})`);
  }
  for (const d of decks) {
    const dir = path.join(decksDir, d.name);
    const fail = (msg) => problems.push(`${d.name}: ${msg}`);
    for (const part of SHARED_PARTS) {
      if (fs.existsSync(path.join(dir, part))) fail(`has its own ${part}/ - should live in _shared`);
    }
    for (const w of validateTags(readMeta(dir).tags).warnings) console.warn(`warning   ${d.name}: ${w}`);
    const hash = readMeta(dir).shared;
    if (!hash || !fs.existsSync(path.join(sharedDir, hash))) fail(`deck.json shared version ${hash} does not exist`);
    if (!fs.existsSync(path.join(dir, 'index.html'))) {
      fail('no index.html');
      continue;
    }
    const files = walk(dir).filter((f) => /\.(html|css)$/.test(f));
    for (const file of files) {
      const text = fs.readFileSync(file, 'latin1');
      const refs = [
        ...[...text.matchAll(/\b(?:src|href)=["']([^"']+)["']/g)].map((m) => m[1]),
        ...[...text.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)].map((m) => m[1]),
      ];
      for (const raw of refs) {
        if (!isLocal(raw)) continue;
        const rel = raw.split(/[?#]/)[0];
        if (!rel) continue;
        let decoded = rel;
        try {
          decoded = decodeURIComponent(rel);
        } catch {}
        // refs inside a CSS file resolve against that file, refs in the HTML against the deck folder
        if (!fs.existsSync(path.resolve(path.dirname(file), decoded))) {
          fail(`${path.relative(dir, file)} references missing file: ${raw}`);
        }
      }
    }
    if (/["'](?:dist|plugin)\//.test(fs.readFileSync(path.join(dir, 'index.html'), 'latin1'))) {
      fail('index.html still has un-rewritten dist/ or plugin/ references');
    }
  }
  if (problems.length) {
    console.error(`check     ${problems.length} problem(s):`);
    for (const p of problems) console.error(`  - ${p}`);
  } else {
    console.log(`check     OK (${decks.length} deck(s))`);
  }
  return problems.length;
}

// --- main ---
const args = process.argv.slice(2);
const opt = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args.splice(i, 2)[1] : undefined;
};
const name = opt('--name');
const title = opt('--title');
const date = opt('--date');
const note = opt('--note');
const vault = opt('--retag');
if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
  console.error('--date must look like YYYY-MM-DD');
  process.exit(1);
}
const indexOnly = args.includes('--index');
const checkOnly = args.includes('--check');
const exportDir = args.find((a) => !a.startsWith('--'));

fs.mkdirSync(decksDir, { recursive: true });
if (checkOnly) process.exit(checkAll() ? 1 : 0);
if (args.includes('--migrate')) {
  migrateAll();
  pruneShared();
  writeIndex();
  process.exit(checkAll() ? 1 : 0);
}
if (vault) {
  retagAll(path.resolve(vault));
  writeIndex();
  process.exit(checkAll() ? 1 : 0);
}
if (!indexOnly) {
  if (!exportDir) {
    console.error('usage: node scripts/add-deck.mjs <export-folder> [--name slug] [--title "Title"]');
    process.exit(1);
  }
  addDeck(path.resolve(exportDir), { name, title, date, note });
  pruneShared();
}
writeIndex();
