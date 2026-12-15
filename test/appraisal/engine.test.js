import { test, describe } from "node:test";
import assert from "node:assert/strict";

import {
  applyScoringMethod,
  classify,
  computeAppraisal,
  criteriaForDepartment,
  identifyImprovementAreas,
  incrementFor,
  validateDepartmentWeightage,
  scoreCriterion,
  validateClassifications,
  validateCriterion,
  validateWeightage,
} from "../../src/services/appraisal/appraisalEngine.js";
import { DEFAULT_CRITERIA, DEFAULT_SETTINGS } from "../../src/services/appraisal/appraisalDefaults.js";
import { monthDueForClose, monthPeriod, istMonthOf } from "../../src/services/appraisal/appraisalPeriod.js";
import { roundDisplay, roundTo } from "../../src/services/appraisal/appraisalMath.js";
import { sanitizeAppraisal } from "../../src/services/appraisal/appraisalAccess.js";
import { buildMyAppraisalSummary } from "../../src/services/appraisal/myAppraisalSummary.js";
import { anniversaryMilestoneOf, buildWorkAnniversaries, fmtTenure, tenureOf } from "../../src/services/appraisal/tenure.js";

const settings = DEFAULT_SETTINGS;
const byKey = (key) => DEFAULT_CRITERIA.find((c) => c.key === key);
const rate = (key, ratingKey) => scoreCriterion(byKey(key), {}, { criterionKey: key, ratingKey });

// A metrics bundle in the shape services/appraisal/appraisalMetrics.js returns.
const metrics = (over = {}) => ({
  tasks: { total: 100, completed: 90, pending: 10, overdue: 10, completedOnTime: 85, completedLate: 5, ...over.tasks },
  projects: {
    list: [
      { name: "Navy", weightage: 40, effectiveWeight: 40, completionRate: 1 },
      { name: "WOS", weightage: 15, effectiveWeight: 15, completionRate: 0.5 },
    ],
    weightedCompletion: (40 * 1 + 15 * 0.5) / 55,
    weightedLoad: 47.5,
    ...over.projects,
  },
  bugs: {
    counted: 6,
    penaltyPoints: 14,
    bySeverity: {
      critical: { label: "Critical", count: 1, penalty: 5, subtotal: 5 },
      major: { label: "Major", count: 2, penalty: 3, subtotal: 6 },
      minor: { label: "Minor", count: 3, penalty: 1, subtotal: 3 },
    },
    ...over.bugs,
  },
  clientChanges: { total: 2, penalized: 0, uncategorized: 2, ...over.clientChanges },
  hr: { leaves: 2, lateMarks: 4, ...over.hr },
});

describe("weightage validation", () => {
  test("default criteria total exactly 100%", () => {
    assert.equal(validateWeightage(DEFAULT_CRITERIA).valid, true);
  });
  test("total below 100 is rejected", () => {
    const r = validateWeightage([{ weightage: 60 }, { weightage: 39.99 }]);
    assert.equal(r.valid, false);
    assert.match(r.message, /short/);
  });
  test("total above 100 is rejected", () => {
    const r = validateWeightage([{ weightage: 60 }, { weightage: 40.01 }]);
    assert.equal(r.valid, false);
    assert.match(r.message, /over/);
  });
  test("decimal weightages that sum to 100 are accepted without float drift", () => {
    assert.equal(validateWeightage([{ weightage: 33.33 }, { weightage: 33.33 }, { weightage: 33.34 }]).valid, true);
  });
});

describe("department-specific criteria", () => {
  const eng = { _id: "d-eng", name: "Engineering" };
  const ops = { _id: "d-ops", name: "Operations" };
  const all = [
    { key: "a", weightage: 90, departments: [] },
    { key: "eng_only", weightage: 10, departments: ["d-eng"] },
    { key: "ops_only", weightage: 10, departments: ["d-ops"] },
  ];

  test("no departments = applies everywhere; listed = only there", () => {
    assert.deepEqual(criteriaForDepartment(all, "d-eng").map((c) => c.key), ["a", "eng_only"]);
    assert.deepEqual(criteriaForDepartment(all, "d-ops").map((c) => c.key), ["a", "ops_only"]);
    assert.deepEqual(criteriaForDepartment(all, null).map((c) => c.key), ["a"]);
  });

  test("each department must total exactly 100%", () => {
    assert.equal(validateDepartmentWeightage(all, [eng, ops]).valid, true);
    const r = validateDepartmentWeightage(all.slice(0, 2), [eng, ops]);
    assert.equal(r.valid, false);
    assert.match(r.message, /^Operations:/);
    assert.equal(r.byDepartment.find((d) => d.name === "Engineering").valid, true);
  });

  test("employees without a department are checked only when they exist", () => {
    assert.equal(validateDepartmentWeightage(all, [eng, ops]).byDepartment.length, 2);
    const r = validateDepartmentWeightage(all, [eng, ops], { includeUnassigned: true });
    assert.equal(r.valid, false); // "No department" only gets the 90% all-department criteria
    assert.match(r.message, /No department/);
  });

  test("per-department weightage overrides the default only in that department", () => {
    const shared = [
      { key: "tasks", weightage: 60, departmentWeightages: [{ department: "d-ops", weightage: 70 }], departments: [] },
      { key: "discipline", weightage: 40, departmentWeightages: [{ department: "d-ops", weightage: 30 }], departments: [] },
    ];
    assert.deepEqual(criteriaForDepartment(shared, "d-eng").map((c) => c.weightage), [60, 40]);
    assert.deepEqual(criteriaForDepartment(shared, "d-ops").map((c) => c.weightage), [70, 30]);
    assert.equal(validateDepartmentWeightage(shared, [eng, ops]).valid, true);
    const broken = [{ ...shared[0] }, { ...shared[1], departmentWeightages: [] }]; // Ops: 70 + 40
    const r = validateDepartmentWeightage(broken, [eng, ops]);
    assert.equal(r.valid, false);
    assert.equal(r.byDepartment.find((d) => d.name === "Operations").total, 110);
  });

  test("an employee is scored only on their department's criteria", () => {
    const criteria = [
      { ...byKey("discipline"), weightage: 50, departments: [] },
      { ...byKey("professionalism"), key: "eng_quality", name: "Code Quality", weightage: 50, departments: ["d-eng"] },
      { ...byKey("professionalism"), key: "ops_sla", name: "SLA Adherence", weightage: 50, departments: ["d-ops"] },
    ];
    const evaluations = ["discipline", "eng_quality", "ops_sla"].map((k) => ({ criterionKey: k, ratingKey: "excellent" }));
    const r = computeAppraisal({ criteria: criteriaForDepartment(criteria, "d-ops"), settings, metrics: {}, evaluations });
    assert.deepEqual(r.entries.map((e) => e.criterionKey), ["discipline", "ops_sla"]);
    assert.equal(r.totalScore, 100);
  });
});

describe("manual rating", () => {
  test("Excellent = 5 / 5", () => {
    const e = rate("professionalism", "excellent");
    assert.equal(e.score, 5);
    assert.equal(e.ratingLabel, "Excellent");
  });
  test("Average = 3.33 / 5", () => {
    assert.equal(roundDisplay(rate("professionalism", "average").score), 3.33);
  });
  test("Poor = 1.67 / 5", () => {
    assert.equal(roundDisplay(rate("professionalism", "poor").score), 1.67);
  });
  test("unrated manual criterion is incomplete and scores 0", () => {
    const e = rate("discipline", undefined);
    assert.equal(e.complete, false);
    assert.equal(e.score, 0);
  });
  test("rating percentages come from configuration, not code", () => {
    const custom = { ...byKey("discipline"), ratingOptions: [{ key: "good", label: "Good", pct: 80 }, { key: "bad", label: "Bad", pct: 10 }] };
    assert.equal(scoreCriterion(custom, {}, { ratingKey: "good" }).score, 4);
  });
});

describe("automatic criteria", () => {
  test("task completion 90/100 at 15% weight = 13.5", () => {
    const e = scoreCriterion({ ...byKey("task_completion"), weightage: 15 }, metrics());
    assert.equal(e.score, 13.5);
    assert.equal(e.performancePct, 90);
  });
  test("timeliness = on time ÷ (completed + overdue)", () => {
    const e = scoreCriterion({ ...byKey("task_timeliness"), weightage: 10 }, metrics());
    assert.equal(roundDisplay(e.performancePct), roundDisplay((85 / 100) * 100));
    assert.equal(roundDisplay(e.score), 8.5);
  });
  test("bug penalty 1×5 + 2×3 + 3×1 = 14, deducted per configured %", () => {
    const e = scoreCriterion(byKey("bug_management"), metrics());
    assert.equal(e.metricValue, 14);
    assert.equal(e.performancePct, 72); // 100 − 14 × 2%
    assert.equal(e.score, 7.2);
  });
  test("changing bug penalties changes the score (configurable, not hard-coded)", () => {
    const heavier = metrics({ bugs: { penaltyPoints: 1 * 10 + 2 * 5 + 3 * 2 } });
    assert.equal(scoreCriterion(byKey("bug_management"), heavier).performancePct, 48);
  });
  test("a penalty criterion never goes negative", () => {
    const e = scoreCriterion(byKey("bug_management"), metrics({ bugs: { penaltyPoints: 500 } }));
    assert.equal(e.score, 0);
    assert.equal(e.performancePct, 0);
  });
  test("floorPct keeps a configured minimum", () => {
    const c = { ...byKey("bug_management"), params: { unitPct: 2, floorPct: 20 } };
    assert.equal(scoreCriterion(c, metrics({ bugs: { penaltyPoints: 500 } })).performancePct, 20);
  });
  test("leaves = HR entered 2 → 80% → 4 / 5", () => {
    const e = scoreCriterion(byKey("leaves"), metrics());
    assert.equal(e.performancePct, 80);
    assert.equal(e.score, 4);
    assert.equal(e.source, "HR entered");
  });
  test("late marks = HR entered 4 → 80% → 4 / 5", () => {
    const e = scoreCriterion(byKey("late_marks"), metrics());
    assert.equal(e.performancePct, 80);
    assert.equal(e.score, 4);
  });
  test("leaves not entered by HR blocks completeness rather than defaulting", () => {
    const e = scoreCriterion(byKey("leaves"), metrics({ hr: { leaves: null } }));
    assert.equal(e.complete, false);
    assert.equal(e.performancePct, null);
  });
  test("project contribution weights completion by project weightage", () => {
    const e = scoreCriterion(byKey("project_contribution"), metrics());
    assert.equal(roundDisplay(e.performancePct), roundDisplay((47.5 / 55) * 100));
  });
  test("no tasks → configured noDataPct, flagged", () => {
    const e = scoreCriterion(byKey("task_completion"), metrics({ tasks: { total: 0, completed: 0, overdue: 0, completedOnTime: 0 } }));
    assert.equal(e.noData, true);
    assert.equal(e.performancePct, 0);
  });
  test("hybrid override replaces the system percentage and records the reason", () => {
    const c = { ...byKey("task_completion"), type: "hybrid", weightage: 20 };
    const e = scoreCriterion(c, metrics(), { overridePct: 100, overrideReason: "Tasks blocked by client" });
    assert.equal(e.systemPct, 90);
    assert.equal(e.score, 20);
    assert.ok(e.steps.some((s) => s.includes("HR adjusted")));
  });
  test("automatic criteria ignore an override", () => {
    const e = scoreCriterion(byKey("task_completion"), metrics(), { overridePct: 100, overrideReason: "x" });
    assert.equal(e.performancePct, 90);
  });
  test("target and bands methods", () => {
    assert.equal(applyScoringMethod("target", 30, { target: 40 }).pct, 75);
    assert.equal(applyScoringMethod("target", 80, { target: 40 }).pct, 100);
    const bands = { bands: [{ min: 0, max: 1, pct: 100 }, { min: 2, max: 3, pct: 60 }, { min: 4, max: null, pct: 0 }] };
    assert.equal(applyScoringMethod("bands", 3, bands).pct, 60);
    assert.equal(applyScoringMethod("bands", 9, bands).pct, 0);
  });
});

describe("classification", () => {
  const c = settings.classifications;
  // Company rating + increment table: [score, rating, employee %, team leader %]
  const TABLE = [
    [0, "Unsatisfactory", 0, 0],
    [59, "Unsatisfactory", 0, 0],
    [60, "Needs improvement", 3, 3],
    [69, "Needs improvement", 3, 3],
    [70, "Developing", 5, 6],
    [79, "Developing", 5, 6],
    [80, "Good", 7, 10],
    [84, "Good", 7, 10],
    [85, "Very good", 9, 14],
    [89, "Very good", 9, 14],
    [90, "Excellent", 12, 18],
    [94, "Excellent", 12, 18],
    [95, "Exceptional", 14, 22],
    [97, "Exceptional", 14, 22],
    [98, "Outstanding", 15, 25],
    [100, "Outstanding", 15, 25],
  ];
  test("every row of the rating + increment table", () => {
    for (const [score, label, emp, lead] of TABLE) {
      const band = classify(score, c);
      assert.equal(band.label, label, `score ${score}`);
      assert.deepEqual(incrementFor(band, false), { group: "member", pct: emp }, `employee @ ${score}`);
      assert.deepEqual(incrementFor(band, true), { group: "leader", pct: lead }, `team leader @ ${score}`);
    }
  });
  test("decimal scores round to whole numbers before matching", () => {
    assert.equal(classify(59.4, c).label, "Unsatisfactory");
    assert.equal(classify(59.5, c).label, "Needs improvement");
    assert.equal(classify(84.49, c).label, "Good");
    assert.equal(classify(97.6, c).label, "Outstanding");
  });
  test("the slabs tile 0–100 with no gaps or overlaps", () => {
    assert.deepEqual(validateClassifications(c, 0), []);
  });
  test("thresholds are configurable and validated for overlap/gaps/coverage", () => {
    assert.deepEqual(validateClassifications(c, 0), []);
    assert.ok(validateClassifications([{ key: "a", label: "A", min: 0, max: 50 }, { key: "b", label: "B", min: 50, max: 100 }]).some((e) => /overlaps/.test(e)));
    assert.ok(validateClassifications([{ key: "a", label: "A", min: 0, max: 40 }, { key: "b", label: "B", min: 45, max: 100 }]).some((e) => /Gap/.test(e)));
    assert.ok(validateClassifications([{ key: "a", label: "A", min: 5, max: 100 }]).some((e) => /start at 0/.test(e)));
    const custom = [{ key: "low", label: "Low", min: 0, max: 49 }, { key: "high", label: "High", min: 50, max: 100 }];
    assert.equal(classify(49, custom).key, "low");
  });
});

describe("final score", () => {
  test("sums every criterion, stays within 0–100, and is fully explainable", () => {
    const evaluations = ["discipline", "policy_compliance", "helping_nature", "professionalism", "critical_behaviour"].map((k) => ({
      criterionKey: k,
      ratingKey: "average",
    }));
    const r = computeAppraisal({ criteria: DEFAULT_CRITERIA, settings, metrics: metrics(), evaluations });
    const manualSum = r.entries.filter((e) => e.type === "manual").reduce((s, e) => s + e.score, 0);
    const expected = (15 * 47.5) / 55 + 20 * 0.9 + 15 * 0.85 + 10 * 0.72 + 5 * 1 + 5 * 0.8 + 5 * 0.8 + manualSum;
    assert.equal(roundDisplay(r.totalScore), roundDisplay(expected));
    assert.equal(r.complete, true);
    assert.ok(r.entries.every((e) => e.steps.length > 1 && e.source));
    assert.ok(r.totalScore >= 0 && r.totalScore <= 100);
  });
  test("missing HR input is reported, not silently scored", () => {
    const r = computeAppraisal({ criteria: DEFAULT_CRITERIA, settings, metrics: metrics({ hr: { leaves: null, lateMarks: null } }), evaluations: [] });
    assert.equal(r.complete, false);
    assert.ok(r.missingInputs.includes("Leaves"));
    assert.ok(r.missingInputs.includes("Late Marks"));
    assert.ok(r.missingInputs.includes("Discipline"));
  });
});

describe("improvement areas", () => {
  test("lists only weak criteria, weakest first, capped", () => {
    const entries = [
      { criterionKey: "a", name: "A", weightage: 10, performancePct: 30, score: 3, maxScore: 10 },
      { criterionKey: "b", name: "B", weightage: 10, performancePct: 90, score: 9, maxScore: 10 },
      { criterionKey: "c", name: "C", weightage: 5, performancePct: 20, score: 1, maxScore: 5 },
      { criterionKey: "d", name: "D", weightage: 5, performancePct: 50, score: 2.5, maxScore: 5 },
    ];
    const areas = identifyImprovementAreas(entries, { thresholdPct: 60, maxItems: 2 });
    assert.deepEqual(areas.map((a) => a.criterionKey), ["c", "a"]);
  });
});

describe("criterion validation", () => {
  test("default criteria are valid", () => {
    for (const c of DEFAULT_CRITERIA) assert.deepEqual(validateCriterion(c), [], c.key);
  });
  test("manual criterion needs rating options; automatic needs a metric", () => {
    assert.ok(validateCriterion({ ...byKey("discipline"), ratingOptions: [] }).length);
    assert.ok(validateCriterion({ ...byKey("task_completion"), metric: "nope" }).length);
    assert.ok(validateCriterion({ ...byKey("leaves"), scoringMethod: "ratio" }).length, "ratio on a count metric");
  });
});

describe("IST periods and scheduler timing", () => {
  test("September 2026 covers exactly 01-Sep 00:00 IST → 30-Sep 23:59:59.999 IST", () => {
    const p = monthPeriod("2026-09");
    assert.equal(p.startAt.toISOString(), "2026-08-31T18:30:00.000Z");
    assert.equal(p.endAt.toISOString(), "2026-09-30T18:29:59.999Z");
    assert.equal(p.dayEnd, "2026-09-30");
  });
  test("September email is due 01-Oct-2026 00:01 IST", () => {
    assert.equal(monthPeriod("2026-09").emailDueAt.toISOString(), "2026-09-30T18:31:00.000Z");
    assert.equal(monthPeriod("2026-10").emailDueAt.toISOString(), "2026-10-31T18:31:00.000Z"); // 01-Nov 00:01 IST
    assert.equal(monthPeriod("2026-11").emailDueAt.toISOString(), "2026-11-30T18:31:00.000Z"); // 01-Dec 00:01 IST
  });
  test("month close fires at 00:01 IST on the 1st, not before, not on UTC", () => {
    assert.equal(monthDueForClose(new Date("2026-09-30T18:30:30.000Z")), null); // 01-Oct 00:00:30 IST
    assert.equal(monthDueForClose(new Date("2026-09-30T18:31:00.000Z")), "2026-09"); // 01-Oct 00:01 IST
    assert.equal(istMonthOf(new Date("2026-09-30T19:00:00.000Z")), "2026-10"); // already October in IST, still Sept in UTC
  });
  test("December → January rolls the year", () => {
    assert.equal(monthDueForClose(new Date("2026-12-31T18:31:00.000Z")), "2026-12");
    assert.equal(monthPeriod("2026-12").emailDueAt.toISOString(), "2026-12-31T18:31:00.000Z");
  });
});

describe("precision", () => {
  test("central rounding is half-up and float-safe", () => {
    assert.equal(roundTo(1.005, 2), 1.01);
    assert.equal(roundDisplay(13.333333), 13.33);
    assert.equal(roundDisplay(86.665), 86.67);
  });
});

describe("sub-criteria roll up into their main criterion", () => {
  const rating = (key, name, weightage, extra = {}) => ({
    key,
    name,
    type: "manual",
    group: "hr_evaluation",
    weightage,
    scoringMethod: "rating",
    ratingOptions: [
      { key: "poor", label: "Poor", pct: 25 },
      { key: "average", label: "Average", pct: 50 },
      { key: "good", label: "Good", pct: 100 },
    ],
    ...extra,
  });
  const main = rating("discipline", "Discipline", 15, { _id: "m1", scoreFromSubCriteria: true, ratingOptions: [] });
  const subs = ["leave", "late", "delegation", "mail"].map((k) => rating(k, k, 25, { _id: `s_${k}`, parentCriterion: "m1" }));
  const other = rating("prof", "Professionalism", 85);

  test("main score is the sum of its sub-criteria, each a share of the main's points", () => {
    const evaluations = [
      { criterionKey: "leave", ratingKey: "poor" },
      { criterionKey: "late", ratingKey: "good" },
      { criterionKey: "delegation", ratingKey: "good" },
      { criterionKey: "mail", ratingKey: "good" },
      { criterionKey: "prof", ratingKey: "good" },
    ];
    const r = computeAppraisal({ criteria: [main, ...subs, other], settings: DEFAULT_SETTINGS, metrics: {}, evaluations });
    const mainEntry = r.entries.find((e) => e.criterionKey === "discipline");
    const subEntries = r.entries.filter((e) => e.parentKey === "discipline");
    assert.equal(subEntries.length, 4);
    assert.ok(subEntries.every((e) => e.maxScore === 3.75));
    assert.equal(roundDisplay(subEntries[0].score), 0.94);
    assert.equal(mainEntry.maxScore, 15);
    assert.equal(roundDisplay(mainEntry.score), roundDisplay(subEntries.reduce((s, e) => s + e.score, 0)));
    // total counts the main criterion once, never the sub-criteria on top
    assert.equal(roundDisplay(r.totalScore), roundDisplay(mainEntry.score + 85));
    assert.ok(r.complete);
  });

  test("sub weightages entered as points of the main share the same way", () => {
    const pointSubs = subs.map((s) => ({ ...s, weightage: 3.75 }));
    const r = computeAppraisal({ criteria: [main, ...pointSubs, other], settings: DEFAULT_SETTINGS, metrics: {}, evaluations: [] });
    assert.ok(r.entries.filter((e) => e.parentKey).every((e) => e.maxScore === 3.75));
    assert.deepEqual(r.missingInputs, ["leave", "late", "delegation", "mail", "Professionalism"]);
  });
});

describe("weekly manual criteria are rated once per week", () => {
  const weekly = {
    key: "punctuality",
    name: "Punctuality",
    type: "manual",
    frequency: "weekly",
    weightage: 100,
    scoringMethod: "rating",
    ratingOptions: [
      { key: "poor", label: "Poor", pct: 25 },
      { key: "good", label: "Good", pct: 100 },
    ],
  };

  test("score is the average of the rated weeks; complete once every week is rated", () => {
    // October 2026 weeks start 5, 12, 19, 26
    const partial = computeAppraisal({
      criteria: [weekly],
      settings: DEFAULT_SETTINGS,
      metrics: {},
      month: "2026-10",
      evaluations: [{ criterionKey: "punctuality", periodRatings: [
        { startDate: "2026-10-05", ratingKey: "good" },
        { startDate: "2026-10-12", ratingKey: "poor" },
      ] }],
    });
    const e = partial.entries[0];
    assert.equal(e.periods.length, 4);
    assert.equal(e.performancePct, 62.5);
    assert.equal(e.score, 62.5);
    assert.equal(e.complete, false);

    const full = computeAppraisal({
      criteria: [weekly],
      settings: DEFAULT_SETTINGS,
      metrics: {},
      month: "2026-10",
      evaluations: [{ criterionKey: "punctuality", periodRatings: ["05", "12", "19", "26"].map((d) => ({ startDate: `2026-10-${d}`, ratingKey: "good" })) }],
    });
    assert.equal(full.entries[0].score, 100);
    assert.ok(full.complete);
  });

  test("absent weeks are left out of the average and don't block completion", () => {
    // Weeks 5, 12, 19, 26 Oct; absent 12th; rated week 12 earlier (ignored).
    const r = computeAppraisal({
      criteria: [weekly],
      settings: DEFAULT_SETTINGS,
      metrics: {},
      month: "2026-10",
      absentWeeks: ["2026-10-12"],
      evaluations: [{ criterionKey: "punctuality", periodRatings: ["05", "12", "19", "26"].map((d) => ({ startDate: `2026-10-${d}`, ratingKey: d === "12" ? "poor" : "good" })) }],
    });
    const e = r.entries[0];
    assert.equal(e.periods.filter((p) => p.absent).length, 1);
    assert.equal(e.performancePct, 100);
    assert.equal(e.score, 100);
    assert.equal(e.ratingLabel, "3/3 rated · 1 absent");
    assert.ok(r.complete);
    assert.equal(r.totalScore, 100);
    assert.equal(r.absenceAdjustment, null);
  });

  test("a criterion absent all month drops out and the rest scale to 100", () => {
    const other = { key: "quality", name: "Quality", type: "manual", weightage: 70, scoringMethod: "rating", ratingOptions: weekly.ratingOptions };
    const r = computeAppraisal({
      criteria: [{ ...weekly, weightage: 30 }, other],
      settings: DEFAULT_SETTINGS,
      metrics: {},
      month: "2026-10",
      absentWeeks: ["2026-10-05", "2026-10-12", "2026-10-19", "2026-10-26"],
      evaluations: [{ criterionKey: "quality", ratingKey: "poor" }],
    });
    const weeklyEntry = r.entries.find((e) => e.criterionKey === "punctuality");
    assert.equal(weeklyEntry.excluded, true);
    assert.equal(weeklyEntry.maxScore, 0);
    assert.ok(r.complete);
    // 70 × 25% = 17.5 of 70 → 25 of 100
    assert.equal(r.totalScore, 25);
    assert.deepEqual(r.absenceAdjustment, { rawTotal: 17.5, countedWeight: 70, fullWeight: 100 });
  });

  test("daily and biweekly periods follow the absent weeks", () => {
    const daily = { ...weekly, frequency: "daily" };
    const d = computeAppraisal({ criteria: [daily], settings: DEFAULT_SETTINGS, metrics: {}, month: "2026-10", absentWeeks: ["2026-10-12"] });
    const absentDays = d.entries[0].periods.filter((p) => p.absent).map((p) => p.startDate);
    // Mon 12 – Sun 18 (Sunday belongs to the week before it)
    assert.deepEqual(absentDays, ["2026-10-12", "2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16", "2026-10-17", "2026-10-18"]);

    const biweekly = { ...weekly, frequency: "biweekly" };
    const oneWeek = computeAppraisal({ criteria: [biweekly], settings: DEFAULT_SETTINGS, metrics: {}, month: "2026-10", absentWeeks: ["2026-10-05"] });
    assert.equal(oneWeek.entries[0].periods.filter((p) => p.absent).length, 0);
    const bothWeeks = computeAppraisal({ criteria: [biweekly], settings: DEFAULT_SETTINGS, metrics: {}, month: "2026-10", absentWeeks: ["2026-10-05", "2026-10-12"] });
    assert.deepEqual(bothWeeks.entries[0].periods.map((p) => p.absent), [true, false]);
  });

  test("monthly manual criteria keep a single rating", () => {
    const monthly = { ...weekly, frequency: "monthly" };
    const r = computeAppraisal({ criteria: [monthly], settings: DEFAULT_SETTINGS, metrics: {}, month: "2026-10", evaluations: [{ criterionKey: "punctuality", ratingKey: "poor" }] });
    assert.equal(r.entries[0].periods, undefined);
    assert.equal(r.entries[0].score, 25);
  });

  test("each week keeps its own independent remark alongside its rating and score", () => {
    const r = computeAppraisal({
      criteria: [weekly],
      settings: DEFAULT_SETTINGS,
      metrics: {},
      month: "2026-10",
      evaluations: [
        {
          criterionKey: "punctuality",
          periodRatings: [
            { startDate: "2026-10-05", ratingKey: "good", comment: "Always on time in week 1" },
            { startDate: "2026-10-12", ratingKey: "poor", comment: "Missed standups twice in week 2" },
          ],
        },
      ],
    });
    const e = r.entries[0];
    assert.equal(e.periods[0].comment, "Always on time in week 1");
    assert.equal(e.periods[0].pct, 100);
    assert.equal(e.periods[1].comment, "Missed standups twice in week 2");
    assert.equal(e.periods[1].pct, 25);
    assert.equal(e.periods[2].comment, "");
  });
});

describe("visibility and user summary", () => {
  test("sanitizeAppraisal exposes weekly scores/remarks and manual comments to the employee while hiding working notes", () => {
    const doc = {
      _id: "a1",
      month: "2026-10",
      status: "finalized",
      totalScore: 80,
      hrInputs: { leaves: 1, lateMarks: 0, notes: "Internal HR note" },
      evaluations: [{ criterionKey: "punctuality" }],
      reopenHistory: [{ reason: "fix" }],
      configSnapshot: { version: 1 },
      missingInputs: [],
      entries: [
        {
          criterionKey: "punctuality",
          name: "Punctuality",
          type: "manual",
          group: "hr_evaluation",
          weightage: 10,
          ratingLabel: "2/4 rated",
          performancePct: 62.5,
          score: 6.25,
          maxScore: 10,
          comment: "Overall note",
          overrideReason: "Secret override",
          steps: ["step 1"],
          periods: [
            { startDate: "2026-10-05", endDate: "2026-10-10", label: "Week 1", ratingLabel: "Good", pct: 100, comment: "Week 1 remark" },
            { startDate: "2026-10-12", endDate: "2026-10-17", label: "Week 2", ratingLabel: "Poor", pct: 25, comment: "Week 2 remark" },
          ],
        },
      ],
    };
    const safe = sanitizeAppraisal(doc, { role: "member" });
    assert.equal(safe.evaluations, undefined);
    assert.equal(safe.hrInputs.notes, undefined);
    assert.equal(safe.entries[0].steps, undefined);
    assert.equal(safe.entries[0].overrideReason, undefined);
    assert.equal(safe.entries[0].comment, "Overall note");
    assert.equal(safe.entries[0].periods[0].comment, "Week 1 remark");
    assert.equal(safe.entries[0].periods[0].pct, 100);
    assert.equal(safe.entries[0].periods[1].comment, "Week 2 remark");
    assert.equal(safe.entries[0].periods[1].pct, 25);
  });

  test("buildMyAppraisalSummary returns current month live score/pointers and all-months average/pointers", () => {
    const finalized = [
      {
        _id: "f2",
        month: "2026-11",
        status: "finalized",
        totalScore: 90,
        baseScore: 90,
        improvementAreas: [],
        entries: [{ criterionKey: "punctuality", name: "Punctuality", type: "manual", score: 9, maxScore: 10, performancePct: 90, periods: [{ startDate: "2026-11-02", label: "Week 1", ratingLabel: "Good", pct: 100, comment: "Great Nov" }] }],
      },
      {
        _id: "f1",
        month: "2026-10",
        status: "finalized",
        totalScore: 70,
        baseScore: 70,
        improvementAreas: [{ criterionKey: "punctuality", name: "Punctuality", score: 5, maxScore: 10, performancePct: 50 }],
        entries: [{ criterionKey: "punctuality", name: "Punctuality", type: "manual", score: 5, maxScore: 10, performancePct: 50, periods: [{ startDate: "2026-10-05", label: "Week 1", ratingLabel: "Average", pct: 50, comment: "Late in Oct" }] }],
      },
    ];
    const current = {
      _id: "c1",
      month: "2026-12",
      status: "in_progress",
      totalScore: 50,
      baseScore: 60,
      directorAssessment: { score: null, comment: "" },
      improvementAreas: [{ criterionKey: "punctuality", name: "Punctuality", score: 4, maxScore: 10, performancePct: 40 }],
      entries: [{ criterionKey: "punctuality", name: "Punctuality", type: "manual", score: 4, maxScore: 10, performancePct: 40, periods: [{ startDate: "2026-12-07", label: "Week 1", ratingLabel: "Poor", pct: 25, comment: "Dec week 1 remark" }] }],
    };

    const s = buildMyAppraisalSummary({ currentMonth: "2026-12", finalizedDocs: finalized, currentDoc: current });
    assert.equal(s.current.month, "2026-12");
    assert.equal(s.current._id, null);
    assert.equal(s.current.criteriaScore, 60);
    assert.equal(s.current.directorPending, true);
    assert.equal(s.current.remarks[0].comment, "Dec week 1 remark");
    assert.equal(s.allMonths.basedOn, "finalized");
    assert.equal(s.allMonths.averageScore, 80);
    assert.equal(s.allMonths.improvementAreas[0].occurrences, 1);
    assert.equal(s.allMonths.remarks.length, 3);
    assert.equal(s.allMonths.criteriaAverages[0].avgPerformancePct, 70);

    // Falls back to current month when no finalized appraisals exist yet
    const firstMonth = buildMyAppraisalSummary({ currentMonth: "2026-12", finalizedDocs: [], currentDoc: current });
    assert.equal(firstMonth.allMonths.basedOn, "current");
    assert.equal(firstMonth.allMonths.averageScore, 50);
    assert.equal(firstMonth.allMonths.improvementAreas.length, 1);
  });
});

describe("multiple feedbacks for a single manual criterion", () => {
  const feedbackCriterion = {
    key: "team_feedback",
    name: "Team Member Feedback",
    type: "manual",
    group: "hr_evaluation",
    weightage: 20,
    scoringMethod: "rating",
    ratingOptions: [
      { key: "poor", label: "Poor", pct: 25 },
      { key: "average", label: "Average", pct: 50 },
      { key: "good", label: "Good", pct: 100 },
    ],
  };

  test("averages all rated feedbacks for the criterion", () => {
    const r = computeAppraisal({
      criteria: [feedbackCriterion],
      settings: DEFAULT_SETTINGS,
      metrics: {},
      evaluations: [
        {
          criterionKey: "team_feedback",
          feedbacks: [
            { label: "Alice", ratingKey: "good", comment: "Very helpful" },
            { label: "Bob", ratingKey: "average", comment: "Needs clearer deadlines" },
            { label: "Cara", ratingKey: "poor", comment: "Rarely available" },
          ],
        },
      ],
    });
    const e = r.entries[0];
    assert.equal(e.feedbacks.length, 3);
    assert.equal(roundDisplay(e.performancePct), 58.33);
    assert.equal(roundDisplay(e.score), 11.67);
    assert.equal(e.ratingLabel, "Avg of 3 feedbacks");
    assert.equal(e.complete, true);
  });

  test("marks incomplete when a saved feedback item is missing a rating", () => {
    const r = computeAppraisal({
      criteria: [feedbackCriterion],
      settings: DEFAULT_SETTINGS,
      metrics: {},
      evaluations: [
        {
          criterionKey: "team_feedback",
          feedbacks: [
            { label: "Alice", ratingKey: "good", comment: "" },
            { label: "Bob", ratingKey: null, comment: "Pending rating" },
          ],
        },
      ],
    });
    assert.equal(r.entries[0].complete, false);
  });

  test("sanitizeAppraisal and buildMyAppraisalSummary include multi-feedback entries", () => {
    const raw = {
      _id: "fb1",
      month: "2026-12",
      status: "in_progress",
      totalScore: 50,
      baseScore: 60,
      directorAssessment: { score: null, comment: "" },
      improvementAreas: [],
      entries: [
        {
          criterionKey: "team_feedback",
          name: "Team Member Feedback",
          type: "manual",
          group: "hr_evaluation",
          weightage: 20,
          ratingLabel: "Avg of 2 feedbacks",
          performancePct: 75,
          score: 15,
          maxScore: 20,
          steps: ["secret step"],
          feedbacks: [
            { id: "1", label: "Alice", ratingLabel: "Good", pct: 100, comment: "Great mentor" },
            { id: "2", label: "Bob", ratingLabel: "Average", pct: 50, comment: "More 1:1s" },
          ],
        },
      ],
    };
    const safe = sanitizeAppraisal(raw, { role: "manager" });
    assert.equal(safe.entries[0].steps, undefined);
    assert.equal(safe.entries[0].feedbacks.length, 2);
    assert.equal(safe.entries[0].feedbacks[0].comment, "Great mentor");

    const summary = buildMyAppraisalSummary({ currentMonth: "2026-12", finalizedDocs: [], currentDoc: safe });
    assert.equal(summary.current.remarks.length, 2);
    assert.equal(summary.current.remarks[0].periodLabel, "Alice");
    assert.equal(summary.current.remarks[1].comment, "More 1:1s");
  });

  test("averages multiple feedbacks within each week and across rated weeks", () => {
    const weeklyFeedback = {
      key: "leave_policy",
      name: "Following Leave Policy",
      type: "manual",
      frequency: "weekly",
      weightage: 3.75,
      scoringMethod: "rating",
      ratingOptions: [
        { key: "poor", label: "Poor", pct: 25 },
        { key: "average", label: "Average", pct: 50 },
        { key: "good", label: "Good", pct: 100 },
      ],
    };

    const r = computeAppraisal({
      criteria: [weeklyFeedback],
      settings: DEFAULT_SETTINGS,
      metrics: {},
      month: "2026-12",
      evaluations: [
        {
          criterionKey: "leave_policy",
          periodRatings: [
            {
              startDate: "2026-12-07",
              feedbacks: [
                { label: "Member 1", ratingKey: "good", comment: "Follows policy" },
                { label: "Member 2", ratingKey: "average", comment: "Late notice once" },
                { label: "Member 3", ratingKey: "average", comment: "Average" },
              ],
            },
            {
              startDate: "2026-12-14",
              ratingKey: "good",
              comment: "Clean week",
            },
          ],
        },
      ],
    });

    const e = r.entries[0];
    assert.equal(roundDisplay(e.periods[0].pct), 66.67);
    assert.equal(e.periods[0].ratingLabel, "Avg of 3 feedbacks");
    assert.equal(e.periods[0].feedbacks.length, 3);
    assert.equal(roundDisplay(e.periods[1].pct), 100);
    assert.equal(roundDisplay(e.performancePct), 83.33);
    assert.equal(roundDisplay(e.score), 3.13);

    const safe = sanitizeAppraisal({ _id: "x", month: "2026-12", status: "in_progress", totalScore: 83.34, entries: [e] }, { role: "manager" });
    const summary = buildMyAppraisalSummary({ currentMonth: "2026-12", finalizedDocs: [], currentDoc: safe });
    assert.equal(summary.current.remarks.length, 4);
    assert.equal(summary.current.remarks[0].periodLabel, "Week 1 · Member 1");
    assert.equal(summary.current.remarks[3].periodLabel, "Week 2");
  });
});

describe("tenure formatting and work anniversaries", () => {
  test("formats 13 months 14 days as 1 year, 1 month and 14 days and carries on years/months", () => {
    const asOf = new Date("2026-12-15T06:00:00Z"); // 2026-12-15 IST
    const joined = new Date("2025-11-01T06:00:00Z"); // 13 months and 14 days ago
    const t = tenureOf(joined, asOf);
    assert.deepEqual(t, { years: 1, months: 1, days: 14, totalMonths: 13 });
    assert.equal(fmtTenure(joined, asOf), "1 year, 1 month and 14 days");

    const twoYears = new Date("2024-12-15T06:00:00Z");
    assert.equal(fmtTenure(twoYears, asOf), "2 years, 0 months and 0 days");

    const underYear = new Date("2026-07-01T06:00:00Z");
    assert.equal(fmtTenure(underYear, asOf), "5 months and 14 days");
  });

  test("identifies completed years and employees completing a year within 4 days", () => {
    const asOf = new Date("2026-12-15T06:00:00Z");
    const users = [
      { _id: "u1", name: "Alice", role: "member", isActive: true, joinedAt: new Date("2025-12-19T06:00:00Z") }, // 4 days to 1 yr
      { _id: "u2", name: "Bob", role: "member", isActive: true, joinedAt: new Date("2024-12-16T06:00:00Z") }, // 1 day to 2 yrs (completed 1 yr)
      { _id: "u3", name: "Cara", role: "member", isActive: true, joinedAt: new Date("2025-12-20T06:00:00Z") }, // 5 days (outside 4-day window)
      { _id: "u4", name: "Dan", role: "member", isActive: true, joinedAt: new Date("2024-12-15T06:00:00Z") }, // 2 years today
      { _id: "u5", name: "Eve", role: "member", isActive: false, joinedAt: new Date("2025-12-17T06:00:00Z") }, // inactive
    ];

    const mAlice = anniversaryMilestoneOf(users[0].joinedAt, asOf);
    assert.equal(mAlice.daysUntilNext, 4);
    assert.equal(mAlice.nextAnniversaryYears, 1);

    const summary = buildWorkAnniversaries(users, asOf);
    assert.equal(summary.upcomingCount, 2);
    assert.deepEqual(
      summary.upcoming.map((u) => [u.name, u.daysRemaining, u.upcomingYears]),
      [
        ["Bob", 1, 2],
        ["Alice", 4, 1],
      ]
    );
    assert.equal(summary.completedCount, 2);
    assert.equal(summary.todayCount, 1);
    assert.deepEqual(
      summary.completed.map((u) => [u.name, u.completedYears, u.isAnniversaryToday]),
      [
        ["Dan", 2, true],
        ["Bob", 1, false],
      ]
    );
    assert.deepEqual(summary.byYears, [
      { years: 2, count: 1 },
      { years: 1, count: 1 },
    ]);
  });
});

describe("Not Required rating option for appraisal pointers", () => {
  const leavePolicySub = {
    key: "leave_policy",
    name: "Following Leave Policy",
    type: "manual",
    frequency: "weekly",
    weightage: 25,
    scoringMethod: "rating",
    parentCriterion: "main1",
    ratingOptions: [
      { key: "poor", label: "Poor", pct: 25 },
      { key: "average", label: "Average", pct: 50 },
      { key: "good", label: "Good", pct: 100 },
    ],
  };

  test("excludes Not Required weeks from weekly average without blocking completion", () => {
    const r = computeAppraisal({
      criteria: [{ ...leavePolicySub, parentCriterion: null, weightage: 10 }],
      settings: DEFAULT_SETTINGS,
      metrics: {},
      month: "2026-12",
      evaluations: [
        {
          criterionKey: "leave_policy",
          periodRatings: [
            { startDate: "2026-12-07", ratingKey: "not_required" },
            { startDate: "2026-12-14", ratingKey: "good" },
            { startDate: "2026-12-21", ratingKey: "not_required" },
            { startDate: "2026-12-28", ratingKey: "good" },
          ],
        },
      ],
    });
    const e = r.entries[0];
    assert.equal(e.complete, true);
    assert.equal(e.performancePct, 100);
    assert.equal(e.score, 10);
    assert.equal(e.ratingLabel, "2/2 rated · 2 not required");
  });

  test("redistributes sub-criterion weightage when all weeks are Not Required", () => {
    const main = { _id: "main1", key: "policy_main", name: "Policy & Conduct", type: "manual", weightage: 15, scoringMethod: "rating", scoreFromSubCriteria: true };
    const sub2 = { ...leavePolicySub, key: "punctuality", name: "Punctuality", frequency: "monthly", weightage: 25 };
    const sub3 = { ...leavePolicySub, key: "dress_code", name: "Dress Code", frequency: "monthly", weightage: 25 };
    const sub4 = { ...leavePolicySub, key: "conduct", name: "Conduct", frequency: "monthly", weightage: 25 };

    const r = computeAppraisal({
      criteria: [main, leavePolicySub, sub2, sub3, sub4],
      settings: DEFAULT_SETTINGS,
      metrics: {},
      month: "2026-12",
      evaluations: [
        {
          criterionKey: "leave_policy",
          periodRatings: [
            { startDate: "2026-12-07", ratingKey: "not_required" },
            { startDate: "2026-12-14", ratingKey: "not_required" },
            { startDate: "2026-12-21", ratingKey: "not_required" },
            { startDate: "2026-12-28", ratingKey: "not_required" },
          ],
        },
        { criterionKey: "punctuality", ratingKey: "good" },
        { criterionKey: "dress_code", ratingKey: "good" },
        { criterionKey: "conduct", ratingKey: "average" },
      ],
    });

    assert.equal(r.complete, true);
    const leaveEntry = r.entries.find((e) => e.criterionKey === "leave_policy");
    assert.equal(leaveEntry.excluded, true);
    assert.equal(leaveEntry.notRequired, true);
    assert.equal(leaveEntry.maxScore, 0);
    assert.equal(leaveEntry.ratingLabel, "Not Required");

    // Remaining 3 subs share the full 15 points (5 pts each): 5 + 5 + 2.5 = 12.5 / 15 (83.33%)
    const mainEntry = r.entries.find((e) => e.criterionKey === "policy_main");
    assert.equal(mainEntry.score, 12.5);
    assert.equal(mainEntry.maxScore, 15);
    assert.equal(roundDisplay(mainEntry.performancePct), 83.33);
  });

  test("excludes top-level Not Required criterion and scales remaining criteria to 100", () => {
    const critA = { ...leavePolicySub, key: "leave_policy", parentCriterion: null, frequency: "monthly", weightage: 20 };
    const critB = { ...leavePolicySub, key: "quality", name: "Quality", parentCriterion: null, frequency: "monthly", weightage: 80 };
    const r = computeAppraisal({
      criteria: [critA, critB],
      settings: DEFAULT_SETTINGS,
      metrics: {},
      month: "2026-12",
      evaluations: [
        { criterionKey: "leave_policy", ratingKey: "not_required" },
        { criterionKey: "quality", ratingKey: "good" },
      ],
    });
    assert.equal(r.complete, true);
    assert.equal(r.totalScore, 100);
    assert.deepEqual(r.absenceAdjustment, { rawTotal: 80, countedWeight: 80, fullWeight: 100 });
    assert.equal(r.entries[0].excluded, true);
    assert.equal(r.entries[0].notRequired, true);
  });

  test("excludes Not Required items in multi-feedback and all-months summary", () => {
    const crit = { ...leavePolicySub, key: "feedback", parentCriterion: null, frequency: "monthly", weightage: 10 };
    const r = computeAppraisal({
      criteria: [crit],
      settings: DEFAULT_SETTINGS,
      metrics: {},
      evaluations: [
        {
          criterionKey: "feedback",
          feedbacks: [
            { label: "Lead 1", ratingKey: "good" },
            { label: "Lead 2", ratingKey: "not_required" },
          ],
        },
      ],
    });
    assert.equal(r.entries[0].complete, true);
    assert.equal(r.entries[0].performancePct, 100);
    assert.equal(r.entries[0].score, 10);

    const summary = buildMyAppraisalSummary({
      currentMonth: "2026-12",
      finalizedDocs: [
        {
          _id: "m1",
          month: "2026-10",
          status: "finalized",
          totalScore: 100,
          baseScore: 100,
          improvementAreas: [],
          entries: [{ criterionKey: "leave_policy", name: "Following Leave Policy", score: 3.75, maxScore: 3.75, performancePct: 100, excluded: false }],
        },
        {
          _id: "m2",
          month: "2026-11",
          status: "finalized",
          totalScore: 100,
          baseScore: 100,
          improvementAreas: [],
          entries: [{ criterionKey: "leave_policy", name: "Following Leave Policy", score: 0, maxScore: 0, performancePct: null, excluded: true, notRequired: true }],
        },
      ],
    });
    assert.equal(summary.allMonths.criteriaAverages[0].monthsCount, 1);
    assert.equal(summary.allMonths.criteriaAverages[0].avgScore, 3.75);
    assert.equal(summary.allMonths.criteriaAverages[0].avgPerformancePct, 100);
  });
});
