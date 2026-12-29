/* =========================================================
   Portable Text for StartupStory's stories (Dec 29 2026; Sanity project jqlny6yt, docs/startupstory.md §4).

   cleanPortableText(value): the `portableText` field kind (services/cmsSchema.js). Checks the block array's shape
   and keeps only what the site renders: blocks with styles normal / h2 / h3 / blockquote and marks strong / em /
   link, plus the custom blocks startupCard { startupSlug }, fundingTable { roundIds }, featureCta {},
   pullQuote { text, attribution } and image { asset, alt }. Link hrefs are sanitised: http(s) and mailto only;
   any other link (javascript:, data:, relative…) loses its link and keeps its text. Every item gets a _key.

   markdownToPortableText(md): Claude's drafts are Markdown; this turns them into the same blocks (## / ### headings,
   > quotes, **bold**, *italic* / _italic_, [text](https://…) links; list items become paragraphs starting "• ",
   since the story schema has no lists). Pure. Tests: test/startupstory.test.js.
========================================================= */

export const PT_STYLES = ["normal", "h2", "h3", "blockquote"];
export const PT_DECORATORS = ["strong", "em"];
export const PT_CUSTOM = ["startupCard", "fundingTable", "featureCta", "pullQuote", "image"];
export const PT_MAX_BLOCKS = 600;
const MAX_TEXT = 20000;

let keySeq = 0;
const newKey = () => `k${Date.now().toString(36).slice(-5)}${(keySeq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const goodKey = (k) => (typeof k === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(k) ? k : "");
const str = (v, max) => String(v ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").slice(0, max);

/** An href the site may link to: http(s) or mailto, else "". */
export function cleanLinkHref(href) {
  const u = String(href ?? "").trim();
  if (!u || u.length > 2000 || /[\s"'<>\\]/.test(u)) return "";
  if (/^mailto:[^@\s]+@[^@\s]+\.[^@\s]+$/i.test(u)) return u;
  try { const p = new URL(u).protocol; return p === "https:" || p === "http:" ? u : ""; } catch { return ""; }
}

function cleanBlock(b) {
  const style = PT_STYLES.includes(b.style) ? b.style : b.style === undefined ? "normal" : null;
  if (!style) return { error: `unknown block style "${String(b.style).slice(0, 20)}"` };
  if (!Array.isArray(b.children)) return { error: "a block needs children" };
  const links = new Map();
  for (const d of Array.isArray(b.markDefs) ? b.markDefs : []) {
    if (!d || typeof d !== "object" || d._type !== "link") continue; // only links are allowed annotations
    const key = goodKey(d._key);
    const href = cleanLinkHref(d.href);
    if (key && href) links.set(key, { _key: key, _type: "link", href });
  }
  const children = [];
  for (const c of b.children) {
    if (!c || typeof c !== "object" || (c._type !== undefined && c._type !== "span")) return { error: "a block's children must be text" };
    const marks = (Array.isArray(c.marks) ? c.marks : []).filter((m) => PT_DECORATORS.includes(m) || links.has(m));
    children.push({ _type: "span", _key: goodKey(c._key) || newKey(), text: str(c.text, MAX_TEXT), marks: [...new Set(marks)] });
  }
  if (!children.length) children.push({ _type: "span", _key: newKey(), text: "", marks: [] });
  const used = new Set(children.flatMap((c) => c.marks));
  return { row: { _type: "block", _key: goodKey(b._key) || newKey(), style, markDefs: [...links.values()].filter((d) => used.has(d._key)), children } };
}

function cleanCustom(b) {
  const _key = goodKey(b._key) || newKey();
  switch (b._type) {
    case "startupCard": {
      const startupSlug = str(b.startupSlug, 120).trim();
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(startupSlug)) return { error: "a startup card needs a startup's slug" };
      return { row: { _type: "startupCard", _key, startupSlug } };
    }
    case "fundingTable": {
      const roundIds = (Array.isArray(b.roundIds) ? b.roundIds : []).map((x) => String(x || "").trim()).filter((x) => /^[a-f0-9]{24}$/i.test(x)).slice(0, 50);
      return { row: { _type: "fundingTable", _key, roundIds } };
    }
    case "featureCta": return { row: { _type: "featureCta", _key } };
    case "pullQuote": {
      const text = str(b.text, 600).trim();
      if (!text) return { error: "a pull quote needs its text" };
      return { row: { _type: "pullQuote", _key, text, attribution: str(b.attribution, 160).trim() } };
    }
    case "image": {
      const id = String((typeof b.asset === "object" ? b.asset?._ref : b.asset) || "");
      if (!/^image-[A-Za-z0-9]+-\d+x\d+-[a-z0-9]+$/.test(id)) return { error: "upload each image first" };
      const alt = str(b.alt, 300).trim();
      return { row: { _type: "image", _key, asset: { _type: "reference", _ref: id }, ...(alt ? { alt } : {}) } };
    }
    default: return { error: `unknown block "${String(b._type).slice(0, 30)}"` };
  }
}

/** A story body → { rows } (clean blocks) or { error }. */
export function cleanPortableText(v) {
  if (!Array.isArray(v)) return { error: "must be a list of blocks" };
  if (v.length > PT_MAX_BLOCKS) return { error: `at most ${PT_MAX_BLOCKS} blocks` };
  const rows = [];
  const keys = new Set();
  for (const [i, b] of v.entries()) {
    if (!b || typeof b !== "object" || Array.isArray(b)) return { error: `block ${i + 1} isn't a block` };
    const out = b._type === "block" ? cleanBlock(b) : cleanCustom(b);
    if (out.error) return { error: `block ${i + 1}: ${out.error}` };
    if (keys.has(out.row._key)) out.row._key = newKey();
    keys.add(out.row._key);
    rows.push(out.row);
  }
  return { rows };
}

/* ---------- Markdown → Portable Text ---------- */

/** One line of Markdown text → { children, markDefs }. */
export function inlineToSpans(text) {
  const children = [];
  const markDefs = [];
  const push = (t, marks) => { if (t) children.push({ _type: "span", _key: newKey(), text: t, marks: [...marks] }); };
  // [text](href), **strong**, __strong__, *em*, _em_ (no nesting of the same mark)
  const rx = /\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*)\*|(?<![\p{L}\p{N}])_([^_\s][^_]*)_(?![\p{L}\p{N}])/gu;
  const walk = (s, marks) => {
    let last = 0;
    let m;
    const local = new RegExp(rx.source, rx.flags);
    while ((m = local.exec(s))) {
      push(s.slice(last, m.index), marks);
      if (m[1] !== undefined) {
        const href = cleanLinkHref(m[2]);
        if (href) {
          const key = `l${markDefs.length}${newKey().slice(-4)}`;
          markDefs.push({ _key: key, _type: "link", href });
          walk(m[1], [...marks, key]);
        } else walk(m[1], marks);
      } else if (m[3] !== undefined || m[4] !== undefined) walk(m[3] ?? m[4], marks.includes("strong") ? marks : [...marks, "strong"]);
      else walk(m[5] ?? m[6], marks.includes("em") ? marks : [...marks, "em"]);
      last = m.index + m[0].length;
    }
    push(s.slice(last), marks);
  };
  walk(String(text ?? ""), []);
  if (!children.length) children.push({ _type: "span", _key: newKey(), text: "", marks: [] });
  return { children, markDefs };
}

const block = (style, text) => ({ _type: "block", _key: newKey(), style, ...inlineToSpans(text) });

export function markdownToPortableText(md) {
  const lines = String(md ?? "").replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let para = [];
  let quote = [];
  const flushPara = () => { if (para.length) out.push(block("normal", para.join(" ").trim())); para = []; };
  const flushQuote = () => { if (quote.length) out.push(block("blockquote", quote.join(" ").trim())); quote = []; };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) { flushPara(); flushQuote(); continue; }
    let m;
    if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) {
      flushPara(); flushQuote();
      // # and ## → h2 (the story title is the page's h1), ### and deeper → h3
      out.push(block(m[1].length <= 2 ? "h2" : "h3", m[2].replace(/\s+#+\s*$/, "")));
      continue;
    }
    if ((m = /^>\s?(.*)$/.exec(line))) { flushPara(); quote.push(m[1]); continue; }
    if ((m = /^(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line))) { flushPara(); flushQuote(); out.push(block("normal", `• ${m[1]}`)); continue; }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line)) { flushPara(); flushQuote(); continue; }
    flushQuote();
    para.push(line);
  }
  flushPara(); flushQuote();
  return out.slice(0, PT_MAX_BLOCKS);
}

/** Blocks → plain text (search, the socialText default, word counts). */
export function portableTextToPlain(blocks) {
  return (Array.isArray(blocks) ? blocks : []).map((b) => (b?._type === "block" ? (b.children || []).map((c) => c.text || "").join("")
    : b?._type === "pullQuote" ? b.text || "" : "")).filter(Boolean).join("\n\n");
}
