// Builds web/skin-remap-*.css: a colour (and minimum type size) mirror of each page's legacy styles.
//
// The legacy stylesheets (the inline <style> of each page + web/studio-theme.css) hard-code
// several hundred colours. Instead of re-theming them rule by rule, this script copies every
// rule's colour declarations, keeps the selector, order and relative specificity, and swaps
// each literal colour for a semantic skin token (var(--rl-surface), var(--rl-text-2) …) chosen
// from what the colour is used for (background / text / border / shadow) and how it looks
// (lightness, chroma, hue). The result is scoped to :root:not([data-skin="classic"]), so the
// classic skin renders exactly as before and every other skin only defines tokens in
// web/skins.css. Legacy text smaller than 12px is raised to 12px the same way, except the
// labels drawn over the stage preview. Run by `npm run build`; edit the legacy CSS or the
// EXCEPTIONS below, never the generated files.
import { readFile, writeFile } from 'node:fs/promises';

const root = new URL('..', import.meta.url);
// SKIN_REMAP_REPORT=1 node scripts/build-skin-remap.mjs prints which role each legacy colour got.
const REPORT = process.env.SKIN_REMAP_REPORT ? [] : null;
const SCOPE = ':root:not([data-skin="classic"])';
const PAGES = [
  { out: 'web/skin-remap-studio.css', sources: ['web/studio.html', 'web/studio-theme.css'] },
  { out: 'web/skin-remap-voice.css', sources: ['web/index.html', 'web/studio-theme.css'] },
  // The dub-only window (web/dub.html) gets its remap as soon as the page exists. Its theme
  // link comes before its own <style>, so the sources keep that order.
  { out: 'web/skin-remap-dub.css', sources: ['web/studio-theme.css', 'web/dub.html'], optional: true },
];

// selector → { property: role | null } for colours the heuristics would misread. null drops it.
const EXCEPTIONS = {
  '.layer-playhead': { 'border-left-color': 'bad' },
  '.layer-kf': { 'background-color': 'warn', 'border-color': 'warn-line' },
  '.layer-clip': { 'background-color': 'selected' },
  '.layer-clip.dialogue-clip': { 'background-color': 'warn-soft' },
  '.color-swatch.active': { 'border-color': 'text' },
  'body.studio-shell .workspace': { 'background-color': 'border' },
};

// Overlay labels on the stage preview stay small so they do not cover the picture.
const FONT_FLOOR = 12;
const FONT_FLOOR_SKIP = /\.(stage-(horizon|projection-overlay|guide|onion-ghost|control-label|depth-label)|object-hotspot-box)\b/;

/* ---------- colour parsing ---------- */
const NAMED = { white: [255, 255, 255, 1], black: [0, 0, 0, 1] };
const COLOR_RE = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|\b(?:white|black)\b/g;

function parseColor(text) {
  if (NAMED[text]) return NAMED[text];
  if (text[0] === '#') {
    let h = text.slice(1);
    if (h.length === 3 || h.length === 4) h = [...h].map(c => c + c).join('');
    if (h.length !== 6 && h.length !== 8) return null;
    const n = i => parseInt(h.slice(i, i + 2), 16);
    return [n(0), n(2), n(4), h.length === 8 ? n(6) / 255 : 1];
  }
  const parts = text.replace(/^rgba?\(|\)$/g, '').split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 3) return null;
  const channel = v => (v.endsWith('%') ? parseFloat(v) * 2.55 : parseFloat(v));
  const alpha = parts[3] === undefined ? 1 : parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]);
  return [channel(parts[0]), channel(parts[1]), channel(parts[2]), alpha];
}

function describe([r, g, b, a]) {
  const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const L = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), C = (max - min) / 255, S = max ? (max - min) / max : 0;
  let H = 0;
  if (max !== min) {
    if (max === r) H = ((g - b) / (max - min)) % 6;
    else if (max === g) H = (b - r) / (max - min) + 2;
    else H = (r - g) / (max - min) + 4;
    H = (H * 60 + 360) % 360;
  }
  return { L, C, S, H, a };
}

function statusOf({ H, S, C }) {
  if (S < 0.2 || C < 0.03) return null;
  if (H >= 80 && H < 170) return 'ok';
  if (H >= 170 && H < 200) return 'info';
  if (H >= 15 && H < 70) return 'warn';
  if (H >= 320 || H < 15) return 'bad';
  return null;
}
const bluish = ({ H }) => H >= 200 && H < 300;

function roleFor(kind, c) {
  const status = statusOf(c);
  if (kind === 'accent') return 'accent';
  if (kind === 'shadow') {
    if (c.C < 0.1 && c.L < 0.2) return 'keep';
    if (status) return status;
    return c.L > 0.6 && c.C < 0.12 ? 'text' : 'accent';
  }
  if (kind === 'bg') {
    if (c.a < 0.4) return c.C < 0.12 ? (c.L > 0.5 ? 'tint' : 'keep') : status || 'accent';
    if (c.L >= 0.2 && c.C >= 0.15) return status && status !== 'info' ? status : 'accent-fill';
    if (c.L > 0.6) return 'keep';
    if (c.L >= 0.2) return c.C < 0.15 ? 'text-2' : 'raised-2';
    if (c.L < 0.2) {
      const soft = statusOf(c);
      if (soft && soft !== 'info' && c.L < 0.06) return soft + '-soft';
      if (bluish(c) && ((c.S >= 0.55 && c.L >= 0.012) || (c.S >= 0.42 && c.L >= 0.045) || (c.H >= 250 && c.S >= 0.25 && c.L >= 0.025))) return 'selected';
      if (c.L < 0.0062) return 'sunken';
      if (c.L < 0.0105) return 'bg';
      if (c.L < 0.0145) return 'surface';
      if (c.L < 0.021) return 'surface-2';
      if (c.L < 0.032) return 'raised';
      return c.L >= 0.08 && c.C < 0.2 ? 'text-3' : 'raised-2';
    }
    return 'raised-2';
  }
  if (kind === 'line') {
    if (c.a < 0.5) return c.C < 0.3 ? 'tint' : status || 'accent-line';
    if (status && c.L >= 0.03) return status + '-line';
    if (bluish(c) && c.C >= 0.15 && c.L >= 0.15) return 'accent-line';
    if (c.L > 0.6) return 'text';
    return c.L < 0.045 ? 'border' : 'border-strong';
  }
  // text, fill, stroke. A dark SVG fill is a shape's surface (plot background, label box),
  // not text on an accent, so it takes the background roles.
  if (kind === 'fill' && c.L < 0.2 && c.a >= 0.4) return roleFor('bg', c);
  if (c.a < 0.4 && c.C < 0.12) return 'tint';
  if (c.L < 0.06) return kind === 'stroke' ? 'border' : 'on-accent';
  if (status && c.S >= 0.25) return status;
  if (bluish(c) && (c.H < 240 ? c.S >= 0.3 && c.C >= 0.2 : c.S >= 0.22 && c.C >= 0.18)) return 'accent';
  if (c.L >= 0.55) return 'text';
  return c.L >= 0.3 ? 'text-2' : 'text-3';
}

function token(role, alpha) {
  if (role === 'tint') return `color-mix(in srgb, var(--rl-text) ${Math.round(alpha * 100)}%, transparent)`;
  const v = `var(--rl-${role})`;
  return alpha < 0.999 ? `color-mix(in srgb, ${v} ${Math.round(alpha * 100)}%, transparent)` : v;
}

function remapValue(value, kind, forced) {
  return value.replace(COLOR_RE, literal => {
    const rgba = parseColor(literal);
    if (!rgba) return literal;
    const c = describe(rgba);
    const role = forced || roleFor(kind, c);
    if (REPORT) REPORT.push([kind, literal, role]);
    if (role === 'keep') return literal;
    return token(role, c.a);
  });
}

/* ---------- CSS parsing ---------- */
function stripComments(css) { return css.replace(/\/\*[\s\S]*?\*\//g, ''); }

function splitTop(text, sep) {
  const out = []; let depth = 0, quote = null, start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (ch === sep && depth === 0) { out.push(text.slice(start, i)); start = i + 1; }
  }
  out.push(text.slice(start));
  return out.map(s => s.trim()).filter(Boolean);
}

// Returns [{ at: '@media …', children: [...] } | { selector, body }]
function parseBlocks(css) {
  const items = []; let i = 0;
  while (i < css.length) {
    const open = css.indexOf('{', i);
    if (open < 0) break;
    const prelude = css.slice(i, open).trim();
    let depth = 1, j = open + 1, quote = null;
    for (; j < css.length && depth; j++) {
      const ch = css[j];
      if (quote) { if (ch === '\\') j++; else if (ch === quote) quote = null; continue; }
      if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '{') depth++;
      else if (ch === '}') depth--;
    }
    const body = css.slice(open + 1, j - 1);
    const cleanPrelude = prelude.replace(/^[;\s]+/, '');
    if (cleanPrelude.startsWith('@media') || cleanPrelude.startsWith('@supports')) items.push({ at: cleanPrelude, children: parseBlocks(body) });
    else if (!cleanPrelude.startsWith('@')) items.push({ selector: cleanPrelude, body });
    i = j;
  }
  return items;
}

const BORDER_SIDES = ['border', 'border-top', 'border-right', 'border-bottom', 'border-left'];
function fontFloor(prop, value, selector) {
  if (prop !== 'font-size' && prop !== 'font') return null;
  if (FONT_FLOOR_SKIP.test(selector)) return null;
  const size = prop === 'font-size' ? value.match(/^(\d+(?:\.\d+)?)px$/) : value.match(/(?:^|\s)(\d+(?:\.\d+)?)px(?=\s*(?:\/|\s))/);
  return size && parseFloat(size[1]) < FONT_FLOOR ? `font-size:${FONT_FLOOR}px` : null;
}

function colorDeclarations(body, selector = '') {
  const out = [];
  for (const decl of splitTop(body, ';')) {
    const colon = decl.indexOf(':');
    if (colon < 0) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    let value = decl.slice(colon + 1).trim();
    const important = /!important\s*$/.test(value);
    value = value.replace(/\s*!important\s*$/, '');
    const imp = important ? '!important' : '';
    if (prop.startsWith('--')) continue;
    const floor = fontFloor(prop, value, selector);
    if (floor) { out.push(['font-size', `${FONT_FLOOR}px`, 'size', imp]); continue; }
    if (prop === 'color' || prop === 'caret-color' || prop === 'text-decoration-color' || prop === '-webkit-text-fill-color') out.push([prop, value, 'text', imp]);
    else if (prop === 'fill') out.push([prop, value, 'fill', imp]);
    else if (prop === 'stroke') out.push([prop, value, 'stroke', imp]);
    else if (prop === 'accent-color') out.push([prop, value, 'accent', imp]);
    else if (prop === 'background-color') out.push([prop, value, 'bg', imp]);
    else if (prop === 'background-image' && /gradient\(/.test(value)) out.push([prop, value, 'bg', imp]);
    else if (prop === 'background') {
      if (/gradient\(/.test(value)) out.push(['background-image', value.match(/(?:repeating-)?(?:linear|radial|conic)-gradient\((?:[^()]|\([^()]*\))*\)/g).join(', '), 'bg', imp]);
      else {
        const colorPart = value.match(COLOR_RE)?.[0] || (/^(transparent|none|inherit|currentcolor|var\([^)]*\))$/i.test(value) ? value : null);
        if (colorPart) {
          out.push(['background-color', colorPart === 'none' ? 'transparent' : colorPart, 'bg', imp]);
          if (!/url\(/.test(value)) out.push(['background-image', 'none', 'bg', imp]);
        }
      }
    } else if (/^border(-(top|right|bottom|left))?-color$/.test(prop) || prop === 'outline-color' || prop === 'column-rule-color') out.push([prop, value, 'line', imp]);
    else if (BORDER_SIDES.includes(prop) || prop === 'outline') {
      if (/^(0|none|0px)$/i.test(value)) continue;
      const colour = value.match(COLOR_RE)?.[0] || value.match(/var\([^)]*\)/)?.[0] || (/\b(transparent|currentcolor)\b/i.test(value) ? value.match(/\b(transparent|currentcolor)\b/i)[0] : null);
      const target = prop === 'outline' ? 'outline-color' : prop + '-color';
      out.push([target, colour || 'currentcolor', 'line', imp]);
    } else if (prop === 'box-shadow' || prop === 'text-shadow') out.push([prop, value, 'shadow', imp]);
  }
  return out;
}

function scopeSelector(selector) {
  if (/^:root\b/.test(selector)) return selector.replace(/^:root/, SCOPE);
  if (/^html\b/.test(selector)) return selector.replace(/^html/, `html:not([data-skin="classic"])`);
  if (/^\[data-desktop/.test(selector)) return SCOPE + selector;
  return `${SCOPE} ${selector}`;
}

function emit(items, stats) {
  const lines = [];
  for (const item of items) {
    if (item.at) {
      const inner = emit(item.children, stats);
      if (inner.length) lines.push(`${item.at}{`, ...inner.map(l => '  ' + l), '}');
      continue;
    }
    const decls = colorDeclarations(item.body, item.selector);
    if (!decls.length) continue;
    const selectors = splitTop(item.selector, ',');
    const rendered = decls.map(([prop, value, kind, imp]) => {
      let forced;
      for (const sel of selectors) if (EXCEPTIONS[sel] && prop in EXCEPTIONS[sel]) forced = EXCEPTIONS[sel][prop];
      if (forced === null) return null;
      if (kind === 'size') return `${prop}:${value}${imp}`;
      const mapped = remapValue(value, kind, forced);
      if (mapped !== value) stats.mapped++;
      return `${prop}:${mapped}${imp}`;
    }).filter(Boolean);
    if (!rendered.length) continue;
    stats.rules++;
    lines.push(`${selectors.map(scopeSelector).join(',')}{${rendered.join(';')}}`);
  }
  return lines;
}

async function sourceCss(path) {
  const text = await readFile(new URL(path, root), 'utf8');
  if (!path.endsWith('.html')) return text;
  return [...text.matchAll(/<style>([\s\S]*?)<\/style>/g)].map(m => m[1]).join('\n');
}

for (const page of PAGES) {
  const present = await Promise.all(page.sources.map(source => readFile(new URL(source, root)).then(() => true, () => false)));
  if (page.optional && present.includes(false)) continue;
  const stats = { rules: 0, mapped: 0 };
  const lines = [];
  for (const source of page.sources) {
    lines.push(`/* ── ${source} ── */`);
    lines.push(...emit(parseBlocks(stripComments(await sourceCss(source))), stats));
  }
  const header = `/* GENERATED by scripts/build-skin-remap.mjs from ${page.sources.join(' + ')}. Do not edit:\n   change the source CSS or the script and run npm run build. Colours here resolve to the\n   active skin's --rl-* tokens (web/skins.css); the classic skin ignores this file. */\n`;
  await writeFile(new URL(page.out, root), header + lines.join('\n') + '\n');
  console.log(`skin remap ${page.out}: ${stats.rules} rules, ${stats.mapped} colours mapped`);
}
if (REPORT) {
  const seen = new Map();
  for (const [kind, literal, role] of REPORT) {
    const key = `${role.padEnd(12)} ${kind.padEnd(6)} ${literal.toLowerCase()}`;
    seen.set(key, (seen.get(key) || 0) + 1);
  }
  for (const [key, n] of [...seen].sort()) console.log(key, n > 1 ? `×${n}` : '');
}
