// Time with the company in IST calendar months and days — the same rule as
// the frontend's tenureOf (wos_frontend/lib/appraisal.js), so reports match
// what the appraisal pages show. e.g. joined 31 Jan, as of 1 Mar → 1 month 1 day.

const istYmd = (d) => new Date(new Date(d).getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10).split("-").map(Number);

export const tenureOf = (joinedAt, asOf = new Date()) => {
  if (!joinedAt || Number.isNaN(new Date(joinedAt).getTime())) return null;
  const [y1, m1, d1] = istYmd(joinedAt);
  const [y2, m2, d2] = istYmd(asOf);
  const today = Date.UTC(y2, m2 - 1, d2);
  // The joining day `k` months on, clamped to short months (31 Jan + 1 → 28 Feb).
  const monthsOn = (k) => Date.UTC(y1, m1 - 1 + k, Math.min(d1, new Date(Date.UTC(y1, m1 + k, 0)).getUTCDate()));
  let months = (y2 - y1) * 12 + (m2 - m1);
  if (monthsOn(months) > today) months -= 1;
  if (months < 0) return null;
  return { months, days: Math.round((today - monthsOn(months)) / 86400000) };
};

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
export const fmtTenure = (joinedAt, asOf) => {
  const t = tenureOf(joinedAt, asOf);
  return t ? `${plural(t.months, "month")} ${plural(t.days, "day")}` : "";
};
