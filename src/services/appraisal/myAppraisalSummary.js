import { roundDisplay } from "./appraisalMath.js";

const avg = (nums) => (nums.length ? roundDisplay(nums.reduce((s, n) => s + n, 0) / nums.length) : null);

// Extract all HR weekly/periodic and manual remarks (plus director comment)
// from a sanitized appraisal document.
export const extractAppraisalRemarks = (doc) => {
  if (!doc) return [];
  const remarks = [];
  for (const entry of doc.entries || []) {
    if (entry.periods?.length) {
      for (const p of entry.periods) {
        const weekLabel = p.label?.split(" (")[0] || p.startDate;
        if (p.feedbacks?.length) {
          p.feedbacks.forEach((f, idx) => {
            if (!f.ratingLabel && !f.comment) return;
            remarks.push({
              month: doc.month,
              status: doc.status,
              criterionKey: entry.criterionKey,
              criterionName: entry.name,
              periodLabel: `${weekLabel} · ${f.label || `Feedback ${idx + 1}`}`,
              startDate: `${p.startDate}-fb-${idx}`,
              endDate: p.endDate,
              ratingLabel: f.ratingLabel || null,
              pct: f.pct ?? null,
              comment: f.comment || "",
            });
          });
          continue;
        }
        if (!p.ratingLabel && !p.comment) continue;
        remarks.push({
          month: doc.month,
          status: doc.status,
          criterionKey: entry.criterionKey,
          criterionName: entry.name,
          periodLabel: weekLabel,
          startDate: p.startDate,
          endDate: p.endDate,
          ratingLabel: p.ratingLabel || null,
          pct: p.pct ?? null,
          comment: p.comment || "",
        });
      }
    }
    if (entry.feedbacks?.length) {
      entry.feedbacks.forEach((f, idx) => {
        if (!f.ratingLabel && !f.comment) return;
        remarks.push({
          month: doc.month,
          status: doc.status,
          criterionKey: entry.criterionKey,
          criterionName: entry.name,
          periodLabel: f.label || `Feedback ${idx + 1}`,
          startDate: `fb-${idx}`,
          endDate: null,
          ratingLabel: f.ratingLabel || null,
          pct: f.pct ?? null,
          comment: f.comment || "",
        });
      });
    }
    if (entry.type === "manual" && entry.comment) {
      remarks.push({
        month: doc.month,
        status: doc.status,
        criterionKey: entry.criterionKey,
        criterionName: entry.name,
        periodLabel: null,
        startDate: null,
        endDate: null,
        ratingLabel: entry.ratingLabel || null,
        pct: entry.performancePct ?? null,
        comment: entry.comment,
      });
    }
  }
  if (doc.directorAssessment?.comment) {
    remarks.push({
      month: doc.month,
      status: doc.status,
      criterionKey: "director_assessment",
      criterionName: "Director's assessment",
      periodLabel: null,
      startDate: null,
      endDate: null,
      ratingLabel:
        doc.directorAssessment.score !== null && doc.directorAssessment.score !== undefined
          ? `${roundDisplay(doc.directorAssessment.score)} / 20`
          : null,
      pct: null,
      comment: doc.directorAssessment.comment,
    });
  }
  return remarks;
};

// Aggregate criteria scores and improvement pointers across a list of appraisal
// documents (sorted newest month first).
const aggregatePointers = (docs) => {
  const impMap = new Map();
  const critMap = new Map();

  for (const doc of docs) {
    for (const area of doc.improvementAreas || []) {
      const existing = impMap.get(area.criterionKey) || {
        criterionKey: area.criterionKey,
        name: area.name,
        occurrences: 0,
        months: [],
        pcts: [],
        latestPerformancePct: area.performancePct ?? null,
      };
      existing.occurrences += 1;
      existing.months.push(doc.month);
      if (area.performancePct !== null && area.performancePct !== undefined) existing.pcts.push(area.performancePct);
      impMap.set(area.criterionKey, existing);
    }

    for (const e of doc.entries || []) {
      if (e.excluded) continue;
      const existing = critMap.get(e.criterionKey) || {
        criterionKey: e.criterionKey,
        name: e.name,
        group: e.group || "automatic",
        parentKey: e.parentKey || null,
        hasSubCriteria: Boolean(e.hasSubCriteria),
        scores: [],
        maxScores: [],
        pcts: [],
      };
      existing.scores.push(e.score || 0);
      existing.maxScores.push(e.maxScore || 0);
      if (e.performancePct !== null && e.performancePct !== undefined) existing.pcts.push(e.performancePct);
      critMap.set(e.criterionKey, existing);
    }
  }

  const improvementAreas = [...impMap.values()]
    .map((x) => ({
      criterionKey: x.criterionKey,
      name: x.name,
      occurrences: x.occurrences,
      months: x.months,
      avgPerformancePct: avg(x.pcts),
      latestPerformancePct: x.latestPerformancePct,
    }))
    .sort((a, b) => b.occurrences - a.occurrences || (a.avgPerformancePct ?? 101) - (b.avgPerformancePct ?? 101));

  const criteriaAverages = [...critMap.values()].map((c) => ({
    criterionKey: c.criterionKey,
    name: c.name,
    group: c.group,
    parentKey: c.parentKey,
    hasSubCriteria: c.hasSubCriteria,
    monthsCount: c.scores.length,
    avgScore: avg(c.scores),
    avgMaxScore: avg(c.maxScores),
    avgPerformancePct: avg(c.pcts),
  }));

  return { improvementAreas, criteriaAverages };
};

// Pure builder for GET /api/appraisals/my summary payload.
// `finalizedDocs` must be sanitized and sorted newest month first.
// `currentDoc` (if any) must also be sanitized.
export const buildMyAppraisalSummary = ({ currentMonth, finalizedDocs = [], currentDoc = null }) => {
  const finalizedCount = finalizedDocs.length;
  const currentIsFinalized = currentDoc?.status === "finalized";
  const allMonthDocs = currentDoc && !currentIsFinalized ? [currentDoc, ...finalizedDocs] : finalizedDocs;
  const averageSourceDocs = finalizedCount > 0 ? finalizedDocs : allMonthDocs;

  const finalizedAverageScore = avg(finalizedDocs.map((d) => d.totalScore ?? 0));
  const allMonthsAverageScore = avg(averageSourceDocs.map((d) => d.totalScore ?? 0));
  const allMonthsCriteriaAverage = avg(averageSourceDocs.map((d) => d.baseScore ?? d.totalScore ?? 0));

  const { improvementAreas: allImprovementAreas, criteriaAverages } = aggregatePointers(averageSourceDocs);
  const allRemarks = allMonthDocs.flatMap(extractAppraisalRemarks);

  const currentRemarks = extractAppraisalRemarks(currentDoc);
  const currentCriteriaScore = currentDoc ? roundDisplay(currentDoc.baseScore ?? currentDoc.totalScore ?? 0) : null;
  const currentScore = currentDoc ? roundDisplay(currentDoc.totalScore ?? 0) : null;
  const directorScore = currentDoc?.directorAssessment?.score ?? null;

  return {
    currentMonth,
    finalizedCount,
    current: currentDoc
      ? {
          _id: currentIsFinalized ? currentDoc._id : null,
          month: currentDoc.month,
          status: currentDoc.status,
          score: currentScore,
          criteriaScore: currentCriteriaScore,
          directorScore,
          directorPending: directorScore === null || directorScore === undefined,
          specialBonusPct: currentDoc.specialBonus?.pct ?? 0,
          classification: currentDoc.classification || null,
          entries: currentDoc.entries || [],
          improvementAreas: currentDoc.improvementAreas || [],
          remarks: currentRemarks,
          hrInputs: currentDoc.hrInputs || null,
        }
      : null,
    allMonths: {
      monthsCount: averageSourceDocs.length,
      basedOn: finalizedCount > 0 ? "finalized" : currentDoc ? "current" : "none",
      averageScore: allMonthsAverageScore,
      finalizedAverageScore,
      criteriaAverageScore: allMonthsCriteriaAverage,
      improvementAreas: allImprovementAreas,
      criteriaAverages,
      remarks: allRemarks,
    },
  };
};
