/* =========================================================
   StartupStory's 5x5 (Dec 29 2026, docs/startupstory.md §2): five tech pillars × five applied sectors, the same
   lists TTFC's Catalyst Awards use (website Awards.jsx). A cell id is "<pillarKey>-<sectorKey>" ("ai-health"),
   the hub page /hubs/ai-health. Stored as one Taxonomy row (key "5x5"), made from DEFAULT_TAXONOMY the first time
   it is read. Keys never change once used (stories, startups and placements point at them); labels do.
   Pure except loadTaxonomy (given the model).
========================================================= */

export const TAXONOMY_KEY = "5x5";

export const DEFAULT_TAXONOMY = Object.freeze({
  pillars: [
    { key: "ai", label: "Artificial Intelligence", labelFr: "Intelligence artificielle" },
    { key: "quantum", label: "Quantum Computing", labelFr: "Informatique quantique" },
    { key: "robotics", label: "Robotics", labelFr: "Robotique" },
    { key: "cleantech", label: "CleanTech & Sustainability", labelFr: "Technologies propres et durabilité" },
    { key: "cyber", label: "Cybersecurity", labelFr: "Cybersécurité" },
  ],
  sectors: [
    { key: "health", label: "Healthcare & Life Sciences", labelFr: "Santé et sciences de la vie" },
    { key: "manufacturing", label: "Manufacturing, Supply Chain & Infrastructure", labelFr: "Fabrication, chaîne d'approvisionnement et infrastructures" },
    { key: "defence", label: "Defence, National Security & Public Safety", labelFr: "Défense, sécurité nationale et sécurité publique" },
    { key: "energy", label: "Energy & Utilities", labelFr: "Énergie et services publics" },
    { key: "finance", label: "Banking, Financial Services & Insurance", labelFr: "Banques, services financiers et assurances" },
  ],
});

export const PILLAR_KEYS = DEFAULT_TAXONOMY.pillars.map((p) => p.key);
export const SECTOR_KEYS = DEFAULT_TAXONOMY.sectors.map((s) => s.key);
export const CELL_IDS = PILLAR_KEYS.flatMap((p) => SECTOR_KEYS.map((s) => `${p}-${s}`));

export const isPillar = (k) => PILLAR_KEYS.includes(k);
export const isSector = (k) => SECTOR_KEYS.includes(k);
export const isCellId = (id) => typeof id === "string" && CELL_IDS.includes(id);
export const cellIdOf = (pillar, sector) => (isPillar(pillar) && isSector(sector) ? `${pillar}-${sector}` : "");
/** "ai-health" → { pillar: "ai", sector: "health" }, or null. */
export function splitCellId(id) {
  if (!isCellId(id)) return null;
  const i = id.indexOf("-");
  return { pillar: id.slice(0, i), sector: id.slice(i + 1) };
}

/** The public / console shape: { pillars: [{ key, label, labelFr }], sectors: [...] } in the default order. */
export function taxonomyView(doc) {
  const pick = (list, defaults) => defaults.map((d) => {
    const own = (list || []).find((x) => x?.key === d.key) || {};
    return { key: d.key, label: own.label || d.label, labelFr: own.labelFr || d.labelFr };
  });
  return { pillars: pick(doc?.pillars, DEFAULT_TAXONOMY.pillars), sectors: pick(doc?.sectors, DEFAULT_TAXONOMY.sectors) };
}

const label = (v, max = 120) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** PUT body → { ok, value } or { ok: false, error }. Same keys, same order; only labels change. */
export function cleanTaxonomyPatch(body) {
  const out = {};
  for (const [field, defaults] of [["pillars", DEFAULT_TAXONOMY.pillars], ["sectors", DEFAULT_TAXONOMY.sectors]]) {
    const list = body?.[field];
    if (!Array.isArray(list)) return { ok: false, error: `${field} must be a list` };
    const keys = list.map((x) => x?.key);
    if (keys.length !== defaults.length || defaults.some((d) => !keys.includes(d.key)) || new Set(keys).size !== keys.length) {
      return { ok: false, error: `${field}: the keys can't change (${defaults.map((d) => d.key).join(", ")})` };
    }
    out[field] = defaults.map((d) => {
      const x = list.find((y) => y.key === d.key);
      const en = label(x.label), fr = label(x.labelFr);
      return { key: d.key, label: en || d.label, labelFr: fr || d.labelFr };
    });
  }
  return { ok: true, value: out };
}

/** The stored taxonomy, made from the defaults the first time (an upsert, so two first reads make one row). */
export async function loadTaxonomy(Taxonomy) {
  let doc = await Taxonomy.findOne({ key: TAXONOMY_KEY }).lean();
  if (!doc) {
    doc = await Taxonomy.findOneAndUpdate({ key: TAXONOMY_KEY },
      { $setOnInsert: { key: TAXONOMY_KEY, pillars: DEFAULT_TAXONOMY.pillars, sectors: DEFAULT_TAXONOMY.sectors } },
      { upsert: true, new: true }).lean();
  }
  return taxonomyView(doc);
}
