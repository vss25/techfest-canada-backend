/* =========================================================
   Quote check for StartupStory drafts (Dec 29 2026): every quotation in a draft must be what the founder actually
   said. checkQuotes(text, segments) finds each quoted passage in the text ("…", “…”, «…») and looks for it,
   word for word, in the interview transcript.
   Normalising is limited to what doesn't change meaning: curly/straight quotes and apostrophes, dashes, case,
   whitespace, and punctuation at the very ends of the quote. Inside the quote it is an exact substring match:
   a changed, added or dropped word is "not found". Pure. Tests: test/startupstory.test.js.
========================================================= */

const MIN_WORDS = 3; // shorter quoted bits ("so-called", titles) aren't quotes of the founder

/** Lowercase, one kind of quote / apostrophe / dash, single spaces. */
export function normaliseQuoteText(s) {
  return String(s ?? "")
    .normalize("NFC")
    .replace(/[\u2018\u2019\u201A\u201B\u2032\u0060\u00B4]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033\u00AB\u00BB]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

const trimEnds = (s) => s.replace(/^[\s"'.,;:!?()[\]-]+|[\s"'.,;:!?()[\]-]+$/g, "");

/** The quoted passages in a draft, in order, as written. */
export function extractQuotes(text) {
  const src = String(text ?? "");
  const out = [];
  const rx = /“([^”]+)”|"([^"\n]+)"|«\s*([^»]+?)\s*»/g;
  let m;
  while ((m = rx.exec(src))) {
    const q = (m[1] ?? m[2] ?? m[3] ?? "").replace(/\s+/g, " ").trim();
    if (q.split(" ").filter(Boolean).length >= MIN_WORDS) out.push(q);
  }
  return out;
}

/** → [{ quote, found, start }]: start = the seconds into the interview where the segment with it begins. */
export function checkQuotes(text, segments = []) {
  const segs = (Array.isArray(segments) ? segments : []).map((s) => ({ start: Number.isFinite(Number(s?.start)) ? Number(s.start) : null, text: normaliseQuoteText(s?.text) }));
  // The whole transcript as one string too, so a quote that runs across two segments is found.
  let whole = "";
  const offsets = [];
  for (const s of segs) {
    offsets.push({ at: whole.length, start: s.start });
    whole += `${s.text} `;
  }
  return extractQuotes(text).map((quote) => {
    const needle = trimEnds(normaliseQuoteText(quote));
    if (!needle) return { quote, found: false, start: null };
    // Whole words only: "we built it" is not in "we built items".
    const wordy = /[\p{L}\p{N}]/u;
    let at = whole.indexOf(needle);
    while (at >= 0 && ((at > 0 && wordy.test(whole[at - 1]) && wordy.test(needle[0]))
      || (wordy.test(whole[at + needle.length] || "") && wordy.test(needle[needle.length - 1])))) at = whole.indexOf(needle, at + 1);
    if (at < 0) return { quote, found: false, start: null };
    let start = null;
    for (const o of offsets) { if (o.at <= at) start = o.start; else break; }
    return { quote, found: true, start };
  });
}
