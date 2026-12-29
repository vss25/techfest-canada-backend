/* =========================================================
   A story's sponsor label in Sanity follows its placements (Dec 29 2026, docs/startupstory.md §6): while a
   partner-content / sponsored-story placement is live on a story, the published story carries placementTypeKey
   and sponsorName (the site shows the label from them); otherwise both are removed. Run when a story placement is
   booked, changed or deleted (routes/ssConsole.js), and every minute for placements whose dates start or end
   (services/ssInterviews.js startSsJobs). Skipped while SS_SANITY_WRITE_TOKEN is unset.
========================================================= */

import Placement from "../models/Placement.js";
import PlacementType from "../models/PlacementType.js";
import { isLive, PLACEMENT_TYPE_SEED } from "./ssPlacements.js";
import { ssCanWrite, ssMutate, ssQuery } from "./ssSanity.js";

async function types() {
  const rows = await PlacementType.find({}).lean();
  return new Map((rows.length ? rows : PLACEMENT_TYPE_SEED).map((t) => [t.key, t]));
}

/** The live placement on this story, or null. Pure. */
export function liveStoryPlacement(rows, byKey, now = new Date()) {
  return rows.map((p) => ({ p, t: byKey.get(p.typeKey) })).find((x) => x.t && x.t.appliesTo === "story" && isLive(x.p, x.t, now)) || null;
}

export async function syncStoryPlacement(storySlug, now = new Date()) {
  if (!ssCanWrite() || !storySlug) return false;
  const byKey = await types();
  const rows = await Placement.find({ targetType: "story", targetId: storySlug, status: { $nin: ["cancelled", "ended"] } }).lean();
  const live = liveStoryPlacement(rows, byKey, now);
  const ids = (await ssQuery(`*[_type == "story" && slug.current == $slug && !(_id in path("drafts.**"))]._id`, { slug: storySlug })) || [];
  const mutations = ids.map((id) => ({ patch: live
    ? { id, set: { placementTypeKey: live.p.typeKey, sponsorName: live.p.sponsorName || "" } }
    : { id, unset: ["placementTypeKey", "sponsorName"] } }));
  if (mutations.length) await ssMutate(mutations);
  await Placement.updateMany({ targetType: "story", targetId: storySlug }, { $set: { storySynced: false } });
  if (live) await Placement.updateOne({ _id: live.p._id }, { $set: { storySynced: true } });
  return true;
}

/** The minute job's part: stories whose placement should have started or ended since the last sync. */
export async function syncDueStoryPlacements(now = new Date()) {
  if (!ssCanWrite()) return 0;
  const byKey = await types();
  const rows = await Placement.find({ targetType: "story", status: { $in: ["scheduled", "live", "ended", "cancelled"] },
    $or: [{ storySynced: true }, { status: { $in: ["scheduled", "live"] }, $or: [{ startsAt: { $lte: now } }, { status: "live" }] }] }).limit(200).lean();
  const due = new Set(rows.filter((p) => !!p.storySynced !== isLive(p, byKey.get(p.typeKey), now)).map((p) => p.targetId));
  for (const slug of due) await syncStoryPlacement(slug, now).catch((err) => console.error("SS PLACEMENT SYNC ERROR:", err?.status || err?.name || "error"));
  return due.size;
}
