// Time with the company in IST calendar years, months and days — the same rule as
// the frontend's tenureOf (wos_frontend/lib/appraisal.js), so reports match
// what the appraisal pages show. e.g. joined 31 Jan, as of 1 Mar → 1 month and 1 day;
// 13 months 14 days → 1 year, 1 month and 14 days.

const istYmd = (d) => new Date(new Date(d).getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10).split("-").map(Number);

const monthsOnFor = (y1, m1, d1) => (k) =>
  Date.UTC(y1, m1 - 1 + k, Math.min(d1, new Date(Date.UTC(y1, m1 + k, 0)).getUTCDate()));

export const tenureOf = (joinedAt, asOf = new Date()) => {
  if (!joinedAt || Number.isNaN(new Date(joinedAt).getTime())) return null;
  const [y1, m1, d1] = istYmd(joinedAt);
  const [y2, m2, d2] = istYmd(asOf);
  const today = Date.UTC(y2, m2 - 1, d2);
  // The joining day `k` months on, clamped to short months (31 Jan + 1 → 28 Feb).
  const monthsOn = monthsOnFor(y1, m1, d1);
  let totalMonths = (y2 - y1) * 12 + (m2 - m1);
  if (monthsOn(totalMonths) > today) totalMonths -= 1;
  if (totalMonths < 0) return null;
  return {
    years: Math.floor(totalMonths / 12),
    months: totalMonths % 12,
    days: Math.round((today - monthsOn(totalMonths)) / 86400000),
    totalMonths,
  };
};

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
export const fmtTenure = (joinedAt, asOf) => {
  const t = tenureOf(joinedAt, asOf);
  if (!t) return "";
  if (t.years > 0) return `${plural(t.years, "year")}, ${plural(t.months, "month")} and ${plural(t.days, "day")}`;
  return `${plural(t.months, "month")} and ${plural(t.days, "day")}`;
};

export const anniversaryMilestoneOf = (joinedAt, asOf = new Date()) => {
  const t = tenureOf(joinedAt, asOf);
  if (!t) return null;
  const [y1, m1, d1] = istYmd(joinedAt);
  const [y2, m2, d2] = istYmd(asOf);
  const today = Date.UTC(y2, m2 - 1, d2);
  const monthsOn = monthsOnFor(y1, m1, d1);
  const isAnniversaryToday = t.years >= 1 && t.months === 0 && t.days === 0;
  const nextAnniversaryYears = t.years + 1;
  const nextAnnivUtc = monthsOn(nextAnniversaryYears * 12);
  const daysUntilNext = isAnniversaryToday ? 0 : Math.round((nextAnnivUtc - today) / 86400000);
  return {
    ...t,
    tenureText: fmtTenure(joinedAt, asOf),
    completedYears: t.years,
    isAnniversaryToday,
    nextAnniversaryYears,
    daysUntilNext,
    nextAnniversaryDate: new Date(nextAnnivUtc).toISOString().slice(0, 10),
  };
};

export const buildWorkAnniversaries = (users = [], asOf = new Date(), { upcomingWindowDays = 4 } = {}) => {
  const upcoming = [];
  const completed = [];
  const yearCounts = new Map();

  for (const u of users) {
    if (u?.isActive === false) continue;
    const joinedAt = u?.joinedAt || u?.createdAt;
    const m = anniversaryMilestoneOf(joinedAt, asOf);
    if (!m) continue;

    const base = {
      _id: u._id,
      name: u.name,
      email: u.email,
      role: u.role,
      designation: u.designation || "",
      department: u.department ? { _id: u.department._id || u.department, name: u.department.name || "" } : null,
      team: u.team ? { _id: u.team._id || u.team, name: u.team.name || "" } : null,
      joinedAt,
      tenure: m.tenureText,
      years: m.years,
      months: m.months,
      days: m.days,
      completedYears: m.completedYears,
      isAnniversaryToday: m.isAnniversaryToday,
    };

    if (m.completedYears >= 1) {
      completed.push(base);
      yearCounts.set(m.completedYears, (yearCounts.get(m.completedYears) || 0) + 1);
    }

    if (m.daysUntilNext >= 1 && m.daysUntilNext <= upcomingWindowDays) {
      upcoming.push({
        ...base,
        upcomingYears: m.nextAnniversaryYears,
        daysRemaining: m.daysUntilNext,
        anniversaryDate: m.nextAnniversaryDate,
      });
    }
  }

  upcoming.sort((a, b) => a.daysRemaining - b.daysRemaining || (a.name || "").localeCompare(b.name || ""));
  completed.sort(
    (a, b) =>
      Number(b.isAnniversaryToday) - Number(a.isAnniversaryToday) ||
      b.completedYears - a.completedYears ||
      b.months - a.months ||
      b.days - a.days ||
      (a.name || "").localeCompare(b.name || "")
  );

  const byYears = [...yearCounts.entries()]
    .sort(([a], [b]) => b - a)
    .map(([years, count]) => ({ years, count }));

  return {
    upcoming,
    completed,
    upcomingCount: upcoming.length,
    completedCount: completed.length,
    todayCount: completed.filter((x) => x.isAnniversaryToday).length,
    byYears,
  };
};
