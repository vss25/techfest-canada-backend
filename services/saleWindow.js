/* =========================================================
   When a ticket type is on sale (pure).
   ---------------------------------------------------------
   Admin › Tickets picks DAYS ("On sale from" / "On sale until"),
   stored as that day at 00:00 UTC. A day means the whole day in
   Toronto: sales open at 12:00 AM Toronto on the first day and
   close at 11:59:59 PM Toronto on the last. (Until Dec 2026 the
   stored instant itself was compared, so the last day was never
   sold and the first day opened the evening before.)
   A stored value that isn't exactly midnight UTC is an exact time
   and is used as it is.
   ========================================================= */
const TZ = "America/Toronto";
const DAY_MS = 24 * 60 * 60 * 1000;

const torontoHour = (ms) => Number(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, hour: "numeric", hourCycle: "h23" }).format(new Date(ms)));

/** 12:00 AM Toronto on the UTC calendar day of `utcMidnight` (ms). */
export function torontoDayStart(utcMidnight) {
  for (const h of [4, 5]) { // EDT, EST
    const t = utcMidnight + h * 60 * 60 * 1000;
    if (torontoHour(t) === 0) return t;
  }
  return utcMidnight + 5 * 60 * 60 * 1000;
}

const isDayOnly = (ms) => ms % DAY_MS === 0;

/** → { opensAt, closesAt } in ms (null = no limit). */
export function saleWindow(type) {
  const ms = (v) => { const t = v ? new Date(v).getTime() : NaN; return Number.isFinite(t) ? t : null; };
  const start = ms(type?.salesStart);
  const end = ms(type?.salesEnd);
  return {
    opensAt: start === null ? null : isDayOnly(start) ? torontoDayStart(start) : start,
    closesAt: end === null ? null : isDayOnly(end) ? torontoDayStart(end + DAY_MS) - 1 : end,
  };
}

/** "early" | "late" | "" (on sale) at `now`. */
export function saleState(type, now = Date.now()) {
  const { opensAt, closesAt } = saleWindow(type);
  const t = new Date(now).getTime();
  if (opensAt !== null && t < opensAt) return "early";
  if (closesAt !== null && t > closesAt) return "late";
  return "";
}
