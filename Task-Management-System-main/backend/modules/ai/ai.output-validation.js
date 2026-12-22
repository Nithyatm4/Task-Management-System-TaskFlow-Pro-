'use strict';

/**
 * Validation for structured assistant output.
 *
 * Two layers:
 *   1. zod schemas enforce the exact shape, field types and content bounds of
 *      whatever the external provider returns (or the local engine produces);
 *   2. semantic checks reject references that are unknown, duplicated,
 *      self-referential, cyclic or outside the authorised context.
 *
 * Provider text is never echoed back in errors: callers get stable field paths
 * and safe messages only.
 */

const { z } = require('zod');
const ApiError = require('../../utils/ApiError');

class OutputValidationError extends Error {
  constructor(issues) {
    super('AI response did not match the required schema');
    this.name = 'OutputValidationError';
    this.issues = issues;
    this.status = 502;
    this.code = 'AI_INVALID_RESPONSE';
  }
}

function safeIssue(issue) {
  const field = issue.path.join('.') || '(root)';
  switch (issue.code) {
    case 'invalid_type':
      return { field, message: 'Missing or invalid type' };
    case 'too_big':
      return { field, message: 'Value is too large or too long' };
    case 'too_small':
      return { field, message: 'Value is too small or too short' };
    case 'invalid_enum_value':
      return { field, message: 'Value is not an allowed option' };
    case 'invalid_string':
      return { field, message: 'Value has an invalid format' };
    case 'unrecognized_keys':
      return { field, message: 'Unexpected field present' };
    case 'custom':
      return { field, message: issue.message };
    default:
      return { field, message: 'Invalid value' };
  }
}

function zodFailure(error) {
  return new OutputValidationError(error.issues.slice(0, 25).map(safeIssue));
}

function invalidIssue(field, message) {
  return new OutputValidationError([{ field, message }]);
}

const PRIORITIES = ['low', 'medium', 'high', 'critical'];
const RISK_LEVELS = ['low', 'medium', 'high'];
const DEFAULT_MAX_ARRAY = 50;

function trimmed(min, max) {
  return z.string().trim().min(min).max(max);
}

function nullableText(max) {
  return z
    .preprocess(
      (value) => {
        if (value === null || value === undefined || value === '') return null;
        return typeof value === 'string' ? value.trim() : value;
      },
      z.string().max(max).nullable()
    )
    .transform((value) => value ?? null);
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isCalendarDate(value) {
  if (!DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

const nullableDate = z
  .preprocess(
    (value) => (value === null || value === undefined || value === '' ? null : value),
    z
      .string()
      .refine((value) => DATE_RE.test(value), 'Use the YYYY-MM-DD format')
      .refine(isCalendarDate, 'Enter a real calendar date')
      .nullable()
  )
  .transform((value) => value ?? null);

const nullableHours = z
  .preprocess(
    (value) => (value === null || value === undefined || value === '' ? null : value),
    z.number().finite().min(0).max(500).nullable()
  )
  .transform((value) => (value === null ? null : Math.round(value * 10) / 10));

const refSchema = trimmed(1, 12).regex(/^[A-Za-z0-9_-]+$/, 'Use letters, numbers, hyphens or underscores');

function parseWith(schema, raw, label) {
  const result = schema.safeParse(raw);
  if (!result.success) {
    const failure = zodFailure(result.error);
    if (label) failure.issues.forEach((issue) => { issue.field = issue.field || label; });
    throw failure;
  }
  return result.data;
}

// ─────────────────────────────── task generation ───────────────────────────────

const subtaskSchema = z
  .object({
    title: trimmed(2, 200),
    estimatedHours: nullableHours,
  })
  .strict();

const taskSuggestionSchema = z
  .object({
    ref: refSchema,
    title: trimmed(3, 200),
    description: trimmed(1, 1000),
    priority: z.enum(PRIORITIES),
    estimatedHours: nullableHours,
    dueDate: nullableDate,
    subtasks: z.array(subtaskSchema).max(8).default([]),
    dependsOn: z.array(refSchema).max(12).default([]),
  })
  .strict();

function taskGenerationSchema(maxTasks) {
  return z
    .object({
      suggestions: z.array(taskSuggestionSchema).min(1).max(maxTasks),
    })
    .strict();
}

/** Detect any cycle in the suggestion dependency graph. */
function findCycle(suggestions) {
  const byRef = new Map(suggestions.map((item) => [item.ref, item]));
  const state = new Map(); // 0/undefined unvisited, 1 visiting, 2 done

  function visit(ref) {
    const current = state.get(ref) || 0;
    if (current === 1) return true;
    if (current === 2) return false;
    state.set(ref, 1);
    const node = byRef.get(ref);
    for (const dependency of node.dependsOn) {
      if (visit(dependency)) return true;
    }
    state.set(ref, 2);
    return false;
  }

  for (const item of suggestions) {
    if (visit(item.ref)) return true;
  }
  return false;
}

function parseTaskGeneration(raw, { maxTasks }) {
  const data = parseWith(taskGenerationSchema(maxTasks), raw);
  const seenRefs = new Set();
  const seenTitles = new Set();

  data.suggestions.forEach((item, index) => {
    const refKey = item.ref.toLowerCase();
    if (seenRefs.has(refKey)) {
      throw invalidIssue(`suggestions.${index}.ref`, 'Duplicate suggestion reference');
    }
    seenRefs.add(refKey);

    const titleKey = item.title.toLowerCase();
    if (seenTitles.has(titleKey)) {
      throw invalidIssue(`suggestions.${index}.title`, 'Duplicate suggested task title');
    }
    seenTitles.add(titleKey);
  });

  const refs = new Map(data.suggestions.map((item) => [item.ref, item]));

  data.suggestions.forEach((item, index) => {
    const seenDeps = new Set();
    item.dependsOn.forEach((dependency, depIndex) => {
      const field = `suggestions.${index}.dependsOn.${depIndex}`;
      if (dependency === item.ref) {
        throw invalidIssue(field, 'A task cannot depend on itself');
      }
      if (!refs.has(dependency)) {
        throw invalidIssue(field, 'Dependency references an unknown suggestion');
      }
      const depKey = dependency.toLowerCase();
      if (seenDeps.has(depKey)) {
        throw invalidIssue(field, 'Duplicate dependency reference');
      }
      seenDeps.add(depKey);
    });
  });

  if (findCycle(data.suggestions)) {
    throw invalidIssue('suggestions', 'Dependency graph contains a cycle');
  }

  return data;
}

// ─────────────────────────────── priority ───────────────────────────────

const priorityOutputSchema = z
  .object({
    suggestedPriority: z.enum(PRIORITIES),
    explanation: z
      .union([
        trimmed(1, 1500),
        z.array(trimmed(1, 500)).min(1).max(8),
      ])
      .transform((value) => (Array.isArray(value) ? value : [value])),
  })
  .strict();

function parsePriorityOutput(raw) {
  return parseWith(priorityOutputSchema, raw);
}

// ─────────────────────────────── deadline risk ───────────────────────────────

const riskOutputSchema = z
  .object({
    predictions: z
      .array(
        z
          .object({
            entityType: z.enum(['task', 'project']),
            entityId: z.number().int().positive(),
            riskLevel: z.enum(RISK_LEVELS),
            confidence: z.number().finite().min(0).max(1),
            explanation: trimmed(1, 1000),
            suggestedAction: nullableText(500),
          })
          .strict()
      )
      .max(DEFAULT_MAX_ARRAY),
  })
  .strict();

/**
 * @param {*} raw
 * @param {{ allowedTaskIds: Set<number>, allowedProjectIds: Set<number> }} scope
 */
function parseRiskOutput(raw, { allowedTaskIds, allowedProjectIds }) {
  const data = parseWith(riskOutputSchema, raw);
  const seen = new Set();
  data.predictions.forEach((prediction, index) => {
    const allowed = prediction.entityType === 'task' ? allowedTaskIds : allowedProjectIds;
    const field = `predictions.${index}.entityId`;
    if (!allowed.has(prediction.entityId)) {
      throw invalidIssue(field, 'Prediction references an entity outside the authorised context');
    }
    const key = `${prediction.entityType}:${prediction.entityId}`;
    if (seen.has(key)) {
      throw invalidIssue(`predictions.${index}`, 'Duplicate prediction for the same entity');
    }
    seen.add(key);
  });
  return data;
}

// ─────────────────────────────── summary ───────────────────────────────

const summaryOutputSchema = z
  .object({
    completedWork: z.array(trimmed(1, 500)).max(10),
    pendingTasks: z.array(trimmed(1, 500)).max(12),
    blockers: z.array(trimmed(1, 500)).max(10),
    progressReport: trimmed(1, 3000),
    suggestedNextActions: z.array(trimmed(1, 500)).min(1).max(8),
  })
  .strict();

function parseSummaryOutput(raw) {
  return parseWith(summaryOutputSchema, raw);
}

// ─────────────────────────────── workload ───────────────────────────────

const workloadOutputSchema = z
  .object({
    summary: trimmed(1, 2000),
    recommendations: z
      .array(
        z
          .object({
            taskId: z.number().int().positive(),
            suggestions: z
              .array(
                z
                  .object({
                    userId: z.number().int().positive(),
                    reason: trimmed(1, 500),
                  })
                  .strict()
              )
              .min(1)
              .max(3),
          })
          .strict()
      )
      .max(30),
  })
  .strict();

/**
 * @param {*} raw
 * @param {{ allowedTaskIds: Set<number>, candidatesByTask: Map<number, Set<number>> }} scope
 */
function parseWorkloadOutput(raw, { allowedTaskIds, candidatesByTask }) {
  const data = parseWith(workloadOutputSchema, raw);
  const seenTasks = new Set();
  data.recommendations.forEach((rec, recIndex) => {
    if (!allowedTaskIds.has(rec.taskId)) {
      throw invalidIssue(
        `recommendations.${recIndex}.taskId`,
        'Recommendation references a task outside the authorised context'
      );
    }
    if (seenTasks.has(rec.taskId)) {
      throw invalidIssue(`recommendations.${recIndex}.taskId`, 'Duplicate recommendation for this task');
    }
    seenTasks.add(rec.taskId);
    const allowedUsers = candidatesByTask.get(rec.taskId) || new Set();
    const seenUsers = new Set();
    rec.suggestions.forEach((suggestion, sIndex) => {
      if (!allowedUsers.has(suggestion.userId)) {
        throw invalidIssue(
          `recommendations.${recIndex}.suggestions.${sIndex}.userId`,
          'Suggestion references an employee outside the authorised candidate list'
        );
      }
      if (seenUsers.has(suggestion.userId)) {
        throw invalidIssue(
          `recommendations.${recIndex}.suggestions.${sIndex}.userId`,
          'Duplicate employee suggestion for this task'
        );
      }
      seenUsers.add(suggestion.userId);
    });
  });
  return data;
}

function toApiError(error) {
  if (error instanceof OutputValidationError) {
    return new ApiError(502, 'AI_INVALID_RESPONSE', 'The AI provider returned an invalid response.', {
      details: error.issues,
    });
  }
  return null;
}

module.exports = {
  OutputValidationError,
  PRIORITIES,
  RISK_LEVELS,
  parseTaskGeneration,
  parsePriorityOutput,
  parseRiskOutput,
  parseSummaryOutput,
  parseWorkloadOutput,
  toApiError,
  isCalendarDate,
};
