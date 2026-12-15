import mongoose from "mongoose";

import { APPRAISAL_STATUSES, CRITERION_TYPES } from "../constants/appraisal.constants.js";

const feedbackSchema = new mongoose.Schema(
  {
    label: { type: String, default: "" },
    ratingKey: { type: String, default: null },
    comment: { type: String, default: "" },
  },
  { _id: true }
);

// HR's per-criterion input: a rating (manual) or an adjustment (hybrid).
// Keyed by criterion key, kept apart from the computed `entries` so a
// recalculation never wipes what HR typed.
const evaluationSchema = new mongoose.Schema(
  {
    criterionKey: { type: String, required: true },
    ratingKey: { type: String, default: null },
    overridePct: { type: Number, default: null, min: 0, max: 100 },
    overrideReason: { type: String, default: "" },
    comment: { type: String, default: "" },
    // Daily/weekly/biweekly manual criteria: one rating and optional remark per period of the month,
    // or multiple feedbacks averaged per period.
    periodRatings: [
      {
        _id: false,
        startDate: { type: String, required: true },
        endDate: { type: String, required: true },
        label: { type: String, default: "" },
        ratingKey: { type: String, default: null },
        comment: { type: String, default: "" },
        feedbacks: { type: [feedbackSchema], default: [] },
      },
    ],
    // Multiple feedbacks for a single manual criterion (e.g. team members
    // rating a team lead); scored as the average of all rated items.
    feedbacks: { type: [feedbackSchema], default: [] },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    updatedAt: { type: Date, default: null },
  },
  { _id: false }
);

// One computed criterion line — a self-contained explanation of where its
// score came from (weightage, method, params, metric value, steps).
const entrySchema = new mongoose.Schema(
  {
    criterionKey: { type: String, required: true },
    name: { type: String, required: true },
    type: { type: String, enum: CRITERION_TYPES, required: true },
    group: { type: String, default: "automatic" },
    weightage: { type: Number, required: true },
    metric: { type: String, default: null },
    scoringMethod: { type: String, required: true },
    params: { type: mongoose.Schema.Types.Mixed, default: {} },
    metricValue: { type: Number, default: null },
    metricDetails: { type: mongoose.Schema.Types.Mixed, default: null },
    systemPct: { type: Number, default: null },
    ratingKey: { type: String, default: null },
    ratingLabel: { type: String, default: null },
    overridePct: { type: Number, default: null },
    overrideReason: { type: String, default: "" },
    comment: { type: String, default: "" },
    performancePct: { type: Number, default: null },
    score: { type: Number, default: 0 },
    maxScore: { type: Number, default: 0 },
    complete: { type: Boolean, default: true },
    noData: { type: Boolean, default: false },
    // Absent for every period of the month: weightage left out of the 100.
    excluded: { type: Boolean, default: false },
    // Marked Not Required (e.g. leave policy when no leave was taken): excluded from average.
    notRequired: { type: Boolean, default: false },
    source: { type: String, default: "" },
    steps: [{ type: String }],
    // Sub-criteria entries name their main criterion; they roll up into it
    // and never count towards the total on their own.
    parentKey: { type: String, default: null },
    // A main criterion scored as the sum of its sub-criteria.
    hasSubCriteria: { type: Boolean, default: false },
    // Periodic manual criteria: frequency and each period's rating.
    frequency: { type: String, default: null },
    periods: { type: mongoose.Schema.Types.Mixed, default: undefined },
    // Multi-feedback manual criteria: list of individual feedback ratings.
    feedbacks: { type: mongoose.Schema.Types.Mixed, default: undefined },
  },
  { _id: false }
);

const reopenSchema = new mongoose.Schema(
  {
    by: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    at: { type: Date, default: Date.now },
    reason: { type: String, required: true },
    oldScore: { type: Number, required: true },
    oldClassification: { type: String, default: null },
    newScore: { type: Number, default: null },
    newClassification: { type: String, default: null },
    refinalizedAt: { type: Date, default: null },
    changes: { type: mongoose.Schema.Types.Mixed, default: null },
  },
  { _id: true }
);

// One employee's appraisal for one IST calendar month. Created lazily as a
// draft (first HR input, dashboard load, or month close) and recalculated
// live until finalized; from then on it's an immutable snapshot — nothing
// re-derives it from tasks/bugs/config again unless HR reopens it.
const employeeAppraisalSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    month: { type: String, required: true, match: /^\d{4}-(0[1-9]|1[0-2])$/ }, // "YYYY-MM", IST
    periodStart: { type: Date, required: true },
    periodEnd: { type: Date, required: true },
    status: { type: String, enum: APPRAISAL_STATUSES, default: "draft" },

    // HR-entered monthly numbers — the ONLY source for appraisal
    // leaves/late marks. null = not entered yet.
    hrInputs: {
      leaves: { type: Number, default: null, min: 0 },
      lateMarks: { type: Number, default: null, min: 0 },
      notes: { type: String, default: "" },
      // Optional score period — lets HR record which date range the
      // performance scores cover (can be shorter than the full month).
      scoreFrom: { type: Date, default: null },
      scoreTo: { type: Date, default: null },
      updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
      updatedAt: { type: Date, default: null },
    },
    evaluations: { type: [evaluationSchema], default: [] },
    // Weeks HR marked the employee absent: each week's Monday ("YYYY-MM-DD",
    // weeks as defined in performancePeriod.js). Absent weeks are left out of
    // every daily/weekly/biweekly rated criterion's average.
    absentWeeks: { type: [String], default: [] },

    // Director's separate assessment, 0–20, on top of the criteria's 100.
    // null = not entered yet (required before finalization).
    directorAssessment: {
      score: { type: Number, default: null, min: 0, max: 20 },
      comment: { type: String, default: "" },
      updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
      updatedAt: { type: Date, default: null },
    },
    // Optional Special Bonus % granted by HR / Director / Admin, added as
    // points after the 120 → 100 conversion (may take the total past 100).
    specialBonus: {
      pct: { type: Number, default: 0, min: 0, max: 100 },
      reason: { type: String, default: "" },
      updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
      updatedAt: { type: Date, default: null },
    },

    entries: { type: [entrySchema], default: [] },
    // Score composition (see composeFinalScore in appraisalEngine.js):
    //   baseScore      criteria total, out of 100
    //   convertedScore (baseScore + director 0–20) ÷ 120 × 100
    //   totalScore     convertedScore + special bonus % — the final score
    // Appraisals finalized before the Director/bonus feature have only
    // totalScore (= criteria total).
    baseScore: { type: Number, default: null },
    convertedScore: { type: Number, default: null },
    totalScore: { type: Number, default: 0 },
    // Set when criteria were left out for a month-long absence and baseScore
    // was scaled up: { rawTotal, countedWeight, fullWeight }.
    absenceAdjustment: { type: mongoose.Schema.Types.Mixed, default: null },
    classification: {
      key: { type: String, default: null },
      label: { type: String, default: null },
      tone: { type: String, default: null },
      employeeIncrementPct: { type: Number, default: null },
      leaderIncrementPct: { type: Number, default: null },
    },
    // Salary increment this appraisal earns, from its rating band:
    // group "leader" (admin, HR, director, team lead, sub-lead, technical
    // coordinator, or anyone managing a project) or "member". Frozen with
    // the rest of the appraisal at finalization.
    increment: {
      group: { type: String, enum: ["leader", "member", null], default: null },
      pct: { type: Number, default: null },
    },
    improvementAreas: [{ criterionKey: String, name: String, score: Number, maxScore: Number, performancePct: Number }],
    missingInputs: [{ type: String }],
    metricsSnapshot: { type: mongoose.Schema.Types.Mixed, default: null },
    configSnapshot: { type: mongoose.Schema.Types.Mixed, default: null },
    // Who the employee was at finalization (name/department/designation can
    // change later; the historical record shouldn't).
    employeeSnapshot: {
      name: String,
      email: String,
      role: String,
      designation: String,
      departmentId: { type: mongoose.Schema.Types.ObjectId, default: null },
      departmentName: String,
      teamName: String,
    },
    department: { type: mongoose.Schema.Types.ObjectId, ref: "Department", default: null },
    calculatedAt: { type: Date, default: null },
    evaluator: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    submittedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    submittedAt: { type: Date, default: null },
    finalizedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    finalizedAt: { type: Date, default: null },
    autoFinalized: { type: Boolean, default: false },
    reopenHistory: { type: [reopenSchema], default: [] },
    // Set once an AppraisalEmailLog row exists for this appraisal — lets the
    // email queue find new finalized appraisals without scanning history.
    emailQueuedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

// One appraisal per employee per month — also the month-close job's
// idempotency guard (drafts are upserted, never blindly inserted).
employeeAppraisalSchema.index({ user: 1, month: 1 }, { unique: true });
employeeAppraisalSchema.index({ month: 1, status: 1 });
employeeAppraisalSchema.index({ month: 1, department: 1 });
employeeAppraisalSchema.index({ status: 1, emailQueuedAt: 1, periodEnd: 1 });

export default mongoose.model("EmployeeAppraisal", employeeAppraisalSchema);
