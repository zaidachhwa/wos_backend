import { Router } from "express";

import {
  getConfig,
  createCriterion,
  updateCriterion,
  updateAllocation,
  reorderCriteria,
  deleteCriterion,
  updateSettings,
  listPositions,
} from "../controllers/appraisalSettingsController.js";
import {
  recordPerformanceEvaluation,
  getPerformanceEvaluations,
  getMonthlyPerformanceBreakdown,
  deletePerformanceEvaluation,
  getEvaluatableEmployees,
} from "../controllers/performanceEvalController.js";
import {
  listAppraisals,
  bulkUpdateInputs,
  getAppraisal,
  openEmployeeMonth,
  recalculateAppraisal,
  updateAppraisalHrInputs,
  updateAbsentWeeks,
  updateEvaluation,
  submit,
  finalize,
  reopen,
  finalizeMonth,
  appraisalAudit,
  employeeHistory,
  myAppraisals,
  teamAppraisals,
  report,
  listEmailLogs,
  retryEmailLog,
  listPeriods,
  closePeriod,
  listClientChanges,
  categorizeClientChange,
  listAudit,
  bulkUpdateDirectorInputs,
  updateDirectorAssessment,
  updateSpecialBonus,
  DIRECTOR_SCORE_ROLES,
  BONUS_ROLES,
} from "../controllers/appraisalsController.js";
import { authenticate, authorize } from "../middleware/auth.js";
import { APPRAISAL_MANAGE_ROLES, APPRAISAL_VIEW_ALL_ROLES, TEAM_LEAD_ROLES } from "../constants/appraisal.constants.js";

// The configurable monthly appraisal module. The legacy score view stays at
// /api/appraisal (appraisalRoutes.js); the old memo system has been removed.
const router = Router();
router.use(authenticate);

const manage = authorize(...APPRAISAL_MANAGE_ROLES);
const viewAll = authorize(...APPRAISAL_VIEW_ALL_ROLES);

// Anyone: own finalized appraisals. Per-record access (self / managed / HR)
// is checked inside the controllers.
router.get("/my", myAppraisals);
router.get("/team", authorize(...TEAM_LEAD_ROLES), teamAppraisals);
router.get("/employee/:userId/history", employeeHistory);

// Configuration
router.get("/config", viewAll, getConfig);
router.get("/positions", viewAll, listPositions);
router.post("/criteria", manage, createCriterion);
router.put("/criteria/allocation", manage, updateAllocation);
router.patch("/criteria/reorder", manage, reorderCriteria);
router.patch("/criteria/:id", manage, updateCriterion);
router.delete("/criteria/:id", manage, deleteCriterion);
router.patch("/settings", manage, updateSettings);

// Multi-frequency Performance Evaluations
router.get("/performance/evaluatable-employees", getEvaluatableEmployees);
router.post("/performance/evaluations", recordPerformanceEvaluation);
router.get("/performance/evaluations", getPerformanceEvaluations);
router.delete("/performance/evaluations/:id", deletePerformanceEvaluation);
router.get("/performance/monthly/:employeeId", getMonthlyPerformanceBreakdown);

// Month roster, inputs, reports
router.get("/", viewAll, listAppraisals);
router.patch("/inputs", manage, bulkUpdateInputs);
// Director's 20% + Special Bonus % grid (per-field role checks inside).
router.patch("/director-inputs", authorize(...new Set([...DIRECTOR_SCORE_ROLES, ...BONUS_ROLES])), bulkUpdateDirectorInputs);
router.post("/finalize-month", manage, finalizeMonth);
router.get("/reports", viewAll, report);
router.get("/emails", manage, listEmailLogs);
router.post("/emails/:id/retry", manage, retryEmailLog);
router.get("/periods", manage, listPeriods);
router.post("/periods/:month/close", manage, closePeriod);
router.get("/client-changes", manage, listClientChanges);
router.patch("/client-changes/:taskId", manage, categorizeClientChange);
router.get("/audit", manage, listAudit);
router.get("/employee/:userId/month/:month", manage, openEmployeeMonth);

// One appraisal — registered last so "/:id" never shadows the paths above.
router.get("/:id", getAppraisal);
router.get("/:id/audit", manage, appraisalAudit);
router.post("/:id/recalculate", manage, recalculateAppraisal);
router.patch("/:id/hr-inputs", manage, updateAppraisalHrInputs);
router.patch("/:id/absent-weeks", manage, updateAbsentWeeks);
router.patch("/:id/evaluations/:criterionKey", manage, updateEvaluation);
router.patch("/:id/director-assessment", authorize(...DIRECTOR_SCORE_ROLES), updateDirectorAssessment);
router.patch("/:id/special-bonus", authorize(...BONUS_ROLES), updateSpecialBonus);
router.post("/:id/submit", manage, submit);
router.post("/:id/finalize", manage, finalize);
router.post("/:id/reopen", manage, reopen);

export default router;
