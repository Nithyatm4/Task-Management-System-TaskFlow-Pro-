'use strict';

/**
 * Deterministic local rule engine.
 *
 * Used whenever no external AI provider is configured. Outputs are explicitly
 * labelled as local/rule-based by the service; they are never presented as
 * model-generated AI. Everything here is pure (no database or network access)
 * so the scoring rules can be tested directly.
 */

const PRIORITY_RANK = { critical: 0, high: 1, medium: 2, low: 3 };
const PRIORITY_WEIGHT = { low: 0, medium: 0.5, high: 2, critical: 3 };
const PROJECT_WEIGHT = { low: -0.25, medium: 0.25, high: 1, critical: 1.5 };
const DAY_MS = 24 * 60 * 60 * 1000;

function round(value, places = 1) {
  const factor = 10 ** places;
  return Math.round((Number(value) + Number.EPSILON) * factor) / factor;
}

function clip(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

function toDate(value) {
  if (!value) return null;
  const text = String(value).slice(0, 10);
  const time = Date.parse(`${text}T00:00:00.000Z`);
  return Number.isNaN(time) ? null : Math.floor(time / DAY_MS);
}

function diffDays(dateValue, asOfDate) {
  const a = toDate(dateValue);
  const b = toDate(asOfDate);
  if (a === null || b === null) return null;
  return a - b;
}

function dayString(time) {
  return new Date(time).toISOString().slice(0, 10);
}

function dateStringOffset(asOfDate, days) {
  const base = Date.parse(`${asOfDate}T00:00:00.000Z`);
  return dayString(base + days * DAY_MS);
}

function asOfToday() {
  return new Date().toISOString().slice(0, 10);
}

function daysSince(timestamp, nowMs) {
  if (!timestamp) return null;
  const parsed = Date.parse(timestamp);
  if (Number.isNaN(parsed)) return null;
  return Math.max(0, Math.floor((nowMs - parsed) / DAY_MS));
}

// ─────────────────────────────── task generation ───────────────────────────────

const DOMAIN_TEMPLATES = [
  {
    key: 'auth',
    pattern: /\b(auth(?:entication|orization)?|login|sign[ -]?in|sso|security|access control|password)\b/i,
    title: 'Implement authentication and access control',
    description: 'Build and verify sign-in, authorization and session safeguards required by the project brief.',
    priority: 'high',
    estimatedHours: 14,
    subtasks: [
      { title: 'Configure identity and session handling', estimatedHours: 5 },
      { title: 'Implement role-based access checks', estimatedHours: 5 },
      { title: 'Test sign-in and permission edge cases', estimatedHours: 4 },
    ],
  },
  {
    key: 'api',
    pattern: /\b(api|apis|endpoint|endpoints|service|backend|integration|webhook)\b/i,
    title: 'Build and document service APIs',
    description: 'Design, implement and document the service endpoints and integration contracts described in the brief.',
    priority: 'high',
    estimatedHours: 16,
    subtasks: [
      { title: 'Define request and response contracts', estimatedHours: 4 },
      { title: 'Implement endpoints and validation', estimatedHours: 8 },
      { title: 'Document API usage and error cases', estimatedHours: 4 },
    ],
  },
  {
    key: 'data',
    pattern: /\b(database|schema|migration|migrate|data model|etl|warehouse|analytics|reporting|report|dashboard)\b/i,
    title: 'Design and deliver the data layer',
    description: 'Model, migrate and validate the data structures and reporting outputs needed by the project.',
    priority: 'high',
    estimatedHours: 14,
    subtasks: [
      { title: 'Finalize the data model and migration plan', estimatedHours: 4 },
      { title: 'Implement schema changes and queries', estimatedHours: 6 },
      { title: 'Validate data quality and rollback steps', estimatedHours: 4 },
    ],
  },
  {
    key: 'ui',
    pattern: /\b(ui|ux|frontend|front-end|portal|page|interface|design|wireframe|responsive|accessibility)\b/i,
    title: 'Build the user-facing interface',
    description: 'Create the accessible interface flows and responsive screens described in the project brief.',
    priority: 'high',
    estimatedHours: 16,
    subtasks: [
      { title: 'Confirm key user flows and wireframes', estimatedHours: 4 },
      { title: 'Implement screens and reusable components', estimatedHours: 8 },
      { title: 'Check accessibility and responsive behavior', estimatedHours: 4 },
    ],
  },
  {
    key: 'payment',
    pattern: /\b(payment|payments|billing|checkout|invoice|subscription|pricing)\b/i,
    title: 'Integrate billing and payment flows',
    description: 'Implement and test the billing, checkout or subscription behaviors required by the brief.',
    priority: 'high',
    estimatedHours: 12,
    subtasks: [
      { title: 'Confirm pricing and billing rules', estimatedHours: 3 },
      { title: 'Integrate the payment flow', estimatedHours: 6 },
      { title: 'Test failure and refund scenarios', estimatedHours: 3 },
    ],
  },
  {
    key: 'notifications',
    pattern: /\b(notification|notifications|email|alert|alerts|reminder|messaging)\b/i,
    title: 'Implement notifications and alerts',
    description: 'Add the notification, reminder or alerting behavior described in the project brief.',
    priority: 'medium',
    estimatedHours: 8,
    subtasks: [
      { title: 'Define notification triggers and templates', estimatedHours: 3 },
      { title: 'Implement delivery and preferences', estimatedHours: 5 },
    ],
  },
  {
    key: 'mobile',
    pattern: /\b(mobile|ios|android|app store|react native|offline)\b/i,
    title: 'Implement the mobile experience',
    description: 'Build and validate the mobile flows, device behavior and offline considerations described in the brief.',
    priority: 'high',
    estimatedHours: 18,
    subtasks: [
      { title: 'Confirm mobile flows and device targets', estimatedHours: 4 },
      { title: 'Implement mobile screens and device APIs', estimatedHours: 10 },
      { title: 'Test on representative devices', estimatedHours: 4 },
    ],
  },
  {
    key: 'migration',
    pattern: /\b(import|export|legacy|cutover|migration|migrate|sync|integration)\b/i,
    title: 'Plan and execute data migration and integrations',
    description: 'Map legacy data or external systems, implement the integration, and prepare rollback steps.',
    priority: 'high',
    estimatedHours: 12,
    subtasks: [
      { title: 'Map source fields and integration contracts', estimatedHours: 4 },
      { title: 'Implement import and reconciliation jobs', estimatedHours: 5 },
      { title: 'Rehearse cutover and rollback', estimatedHours: 3 },
    ],
  },
];

function titleAlreadyUsed(existingTitles, title) {
  return existingTitles.has(title.toLowerCase());
}

function localTaskPlan({ project, description, focus, existingTitles = [], maxTasks = 8 }) {
  const name = clip(project?.name || 'this project', 120);
  const brief = clip(description, 420);
  const focusText = focus ? clip(focus, 120) : '';
  const existing = new Set([...existingTitles].map((title) => String(title).trim().toLowerCase()));
  const limit = Math.max(1, Math.min(30, Number(maxTasks) || 8));
  const candidates = [];

  const contextLine = focusText
    ? `Focus: ${focusText}. Project: ${name}.`
    : `Project: ${name}.`;

  candidates.push({
    key: 'scope',
    title: 'Define scope and acceptance criteria',
    description: `${contextLine} Clarify deliverables, constraints and acceptance criteria from the brief: ${clip(brief, 260)}`,
    priority: 'medium',
    estimatedHours: 6,
    dependsOnKeys: [],
    subtasks: [
      { title: 'Confirm success metrics and acceptance criteria', estimatedHours: 3 },
      { title: 'Review scope, risks and constraints with stakeholders', estimatedHours: 3 },
    ],
  });

  candidates.push({
    key: 'core',
    title: focusText ? `Deliver ${focusText}` : 'Implement core project deliverables',
    description: `${contextLine} Complete the main deliverables described in the brief and review them with the project manager: ${clip(brief, 260)}`,
    priority: 'high',
    estimatedHours: 24,
    dependsOnKeys: ['scope'],
    subtasks: [
      { title: 'Break down implementation work into tracked items', estimatedHours: 4 },
      { title: 'Complete the core deliverables', estimatedHours: 14 },
      { title: 'Review implementation against acceptance criteria', estimatedHours: 6 },
    ],
  });

  let matchedDomains = 0;
  for (const template of DOMAIN_TEMPLATES) {
    if (matchedDomains >= 3) break;
    if (!template.pattern.test(brief) && !(focusText && template.pattern.test(focusText))) continue;
    if (template.title.toLowerCase() === `deliver ${focusText}`.toLowerCase()) continue;
    matchedDomains += 1;
    candidates.push({
      key: `domain_${template.key}`,
      title: template.title,
      description: `${contextLine} ${template.description} Brief reference: ${clip(brief, 220)}`,
      priority: template.priority,
      estimatedHours: template.estimatedHours,
      dependsOnKeys: ['scope'],
      subtasks: template.subtasks,
    });
  }

  candidates.push({
    key: 'qa',
    title: 'Prepare quality assurance and test plan',
    description: `${contextLine} Define test coverage, verify acceptance criteria and record defects before release. Brief reference: ${clip(brief, 220)}`,
    priority: 'high',
    estimatedHours: 10,
    dependsOnKeys: ['scope', 'core'],
    subtasks: [
      { title: 'Draft test scenarios and acceptance checklist', estimatedHours: 4 },
      { title: 'Execute functional and regression checks', estimatedHours: 4 },
      { title: 'Confirm defect fixes and sign-off', estimatedHours: 2 },
    ],
  });

  candidates.push({
    key: 'release',
    title: 'Plan deployment and go-live',
    description: `${contextLine} Prepare release checks, deployment steps, owner communication and rollback options. Brief reference: ${clip(brief, 220)}`,
    priority: 'medium',
    estimatedHours: 6,
    dependsOnKeys: ['scope', 'core', 'qa'],
    subtasks: [
      { title: 'Document deployment steps and rollback plan', estimatedHours: 3 },
      { title: 'Coordinate go-live and post-release checks', estimatedHours: 3 },
    ],
  });

  const selected = [];
  for (const candidate of candidates) {
    if (selected.length >= limit) break;
    if (titleAlreadyUsed(existing, candidate.title)) continue;
    selected.push(candidate);
  }

  if (selected.length === 0) {
    let title = focusText ? `Review next steps for ${focusText}` : `Review next steps for ${name}`;
    title = clip(title, 180);
    let suffix = 2;
    while (titleAlreadyUsed(existing, title)) {
      title = clip(`${title} (${suffix})`, 200);
      suffix += 1;
    }
    selected.push({
      key: 'fallback',
      title,
      description: `${contextLine} Existing project tasks already cover the obvious delivery phases. Review the remaining scope and create follow-up work from this brief: ${clip(brief, 240)}`,
      priority: 'medium',
      estimatedHours: 4,
      dependsOnKeys: [],
      subtasks: [],
    });
  }

  const keyToRef = new Map();
  selected.forEach((candidate, index) => keyToRef.set(candidate.key, `T${index + 1}`));

  return selected.map((candidate) => ({
    ref: keyToRef.get(candidate.key),
    title: clip(candidate.title, 200),
    description: clip(candidate.description, 1000),
    priority: candidate.priority,
    estimatedHours: candidate.estimatedHours,
    dueDate: null,
    subtasks: (candidate.subtasks || []).slice(0, 8).map((subtask) => ({
      title: clip(subtask.title, 200),
      estimatedHours: subtask.estimatedHours,
    })),
    dependsOn: (candidate.dependsOnKeys || [])
      .map((key) => keyToRef.get(key))
      .filter(Boolean),
  }));
}

function localTaskGeneration(input) {
  return { suggestions: localTaskPlan(input) };
}

// ─────────────────────────────── priority ───────────────────────────────

function buildPrioritySignals({ task, project, openDependencies = 0, openDependents = 0, asOfDate }) {
  const days = task.due_date ? diffDays(task.due_date, asOfDate) : null;
  return {
    dueDate: task.due_date ?? null,
    daysUntilDue: days,
    overdueDays: days !== null && days < 0 ? -days : null,
    status: task.status,
    currentPriority: task.priority,
    estimatedHours: task.estimated_hours ?? null,
    openDependencies,
    openDependents,
    project: project
      ? {
          id: Number(project.id),
          name: project.name,
          priority: project.priority ?? null,
          status: project.status ?? null,
          progress: Number(project.progress ?? 0),
          endDate: project.end_date ?? null,
        }
      : null,
  };
}

function localPriorityRecommendation({ task, project = null, openDependencies = 0, openDependents = 0, asOfDate = asOfToday() }) {
  const signals = buildPrioritySignals({
    task,
    project,
    openDependencies,
    openDependents,
    asOfDate,
  });
  const terminal = ['completed', 'done', 'cancelled'].includes(task.status);
  const explanation = [];
  let score = 2;

  if (terminal) {
    explanation.push(
      task.status === 'cancelled'
        ? 'Task is cancelled; priority only becomes relevant if the task is reopened.'
        : 'Task is already completed; priority is retained for the record but no longer drives scheduling.'
    );
    return {
      taskId: Number(task.id),
      taskTitle: task.title,
      projectId: task.project_id ?? null,
      projectName: task.project_name ?? null,
      currentPriority: task.priority,
      suggestedPriority: 'low',
      changeRecommended: task.priority !== 'low',
      score: 0,
      analysisMethod: 'deterministic_rules',
      signals,
      explanation,
    };
  }

  const days = signals.daysUntilDue;
  if (days === null) {
    explanation.push('Deadline: no due date is recorded, so urgency relies on business priority, status, dependencies and project importance.');
  } else if (days < 0) {
    score += 3;
    explanation.push(`Deadline: overdue by ${-days} day(s) (due ${signals.dueDate}); deadline pressure is high.`);
  } else if (days <= 2) {
    score += 2.5;
    explanation.push(`Deadline: due in ${days} day(s) (${signals.dueDate}); immediate deadline pressure.`);
  } else if (days <= 7) {
    score += 1.5;
    explanation.push(`Deadline: due in ${days} day(s) (${signals.dueDate}); approaching deadline.`);
  } else if (days <= 14) {
    score += 0.5;
    explanation.push(`Deadline: due in ${days} day(s) (${signals.dueDate}); moderate lead time remains.`);
  } else {
    explanation.push(`Deadline: due in ${days} day(s) (${signals.dueDate}); deadline is not urgent yet.`);
  }

  const businessWeight = PRIORITY_WEIGHT[task.priority] ?? 0;
  score += businessWeight;
  explanation.push(`Business priority is ${task.priority}, which contributes ${businessWeight.toFixed(1)} to the priority score.`);

  if (project) {
    const projectWeight = PROJECT_WEIGHT[project.priority] ?? 0;
    score += projectWeight;
    explanation.push(
      `Project importance: "${project.name}" is ${project.status || 'active'} with ${project.priority || 'unspecified'} priority and ${Number(project.progress || 0)}% progress (weight ${projectWeight.toFixed(1)}).`
    );
  } else {
    explanation.push('Project importance: no project context is attached to this task.');
  }

  let statusWeight = 0;
  if (task.status === 'blocked') {
    statusWeight = 0.75;
    explanation.push('Status is blocked; resolving and escalating the blocker increases priority.');
  } else if (task.status === 'in_review') {
    statusWeight = 0.5;
    explanation.push('Status is in review; finishing pending feedback keeps delivery moving.');
  } else if (task.status === 'inprogress') {
    statusWeight = 0.5;
    explanation.push('Status is in progress; active work benefits from a clear priority signal.');
  } else if (task.status === 'backlog') {
    statusWeight = -0.5;
    explanation.push('Status is backlog; work is not yet queued for execution.');
  } else {
    explanation.push(`Status is ${task.status}; no extra status adjustment is needed.`);
  }
  score += statusWeight;

  if (openDependencies > 0) {
    score += Math.min(0.5, 0.25 * openDependencies);
    explanation.push(`Dependencies: ${openDependencies} unfinished prerequisite task(s) remain before this task can complete.`);
  } else {
    explanation.push('Dependencies: no unfinished prerequisite tasks are recorded.');
  }

  if (openDependents > 0) {
    score += Math.min(1.5, 0.75 * openDependents);
    explanation.push(`Downstream impact: ${openDependents} other task(s) depend on this task.`);
  } else {
    explanation.push('Downstream impact: no other tasks are waiting on this task.');
  }

  score = round(Math.max(0, Math.min(10, score)), 1);
  let suggestedPriority = 'low';
  if (score >= 6.5) suggestedPriority = 'critical';
  else if (score >= 4.5) suggestedPriority = 'high';
  else if (score >= 2.5) suggestedPriority = 'medium';

  explanation.push(`Deterministic rule score ${score.toFixed(1)} maps to a suggested priority of ${suggestedPriority}.`);

  return {
    taskId: Number(task.id),
    taskTitle: task.title,
    projectId: task.project_id ?? null,
    projectName: task.project_name ?? null,
    currentPriority: task.priority,
    suggestedPriority,
    changeRecommended: suggestedPriority !== task.priority,
    score,
    analysisMethod: 'deterministic_rules',
    signals,
    explanation,
  };
}

// ─────────────────────────────── deadline risk (rules) ───────────────────────────────

function riskLevelForScore(score) {
  if (score >= 50) return 'high';
  if (score >= 25) return 'medium';
  return 'low';
}

function localRuleRisk({ tasks = [], projects = [], asOfDate = asOfToday(), nowMs = Date.now() }) {
  const taskEntries = [];
  const allTaskLevels = { high: 0, medium: 0, low: 0 };

  for (const task of tasks) {
    const indicators = [];
    let score = 0;
    const days = task.due_date ? diffDays(task.due_date, asOfDate) : null;
    const openDeps = Number(task.open_dependencies || 0);
    const openDependents = Number(task.open_dependents || 0);
    const estimated = task.estimated_hours == null ? null : Number(task.estimated_hours);
    const actualHours = round(Number(task.actual_minutes || 0) / 60, 1);

    if (days !== null && days < 0) {
      score += 45;
      indicators.push({
        code: 'overdue',
        severity: 'high',
        detail: `Overdue by ${-days} day(s) (due ${task.due_date}).`,
      });
    } else if (days !== null && days <= 3) {
      score += 30;
      indicators.push({
        code: 'due_soon',
        severity: 'medium',
        detail: days === 0 ? 'Due today.' : `Due in ${days} day(s) (${task.due_date}).`,
      });
    }

    if (task.status === 'blocked') {
      score += 25;
      indicators.push({ code: 'blocked_status', severity: 'high', detail: 'Task status is blocked.' });
    }

    if (openDeps > 0) {
      score += 15;
      indicators.push({
        code: 'unfinished_dependencies',
        severity: 'medium',
        detail: `${openDeps} unfinished prerequisite task(s) remain before completion.`,
      });
    }

    if (estimated !== null && estimated > 0 && actualHours > estimated) {
      score += 20;
      indicators.push({
        code: 'effort_overrun',
        severity: 'medium',
        detail: `Logged ${actualHours} h already exceeds the ${estimated} h estimate.`,
      });
    }

    if (estimated !== null && estimated > 0 && days !== null && days >= 0) {
      const windowHours = Math.max(1, days + 1) * 8;
      if (estimated > windowHours) {
        score += 15;
        indicators.push({
          code: 'effort_exceeds_window',
          severity: 'medium',
          detail: `${estimated} estimated hour(s) exceed the roughly ${windowHours} h available before the due date at 8 h/day.`,
        });
      }
    }

    const lastActivity = task.last_history_at || task.last_activity_at || task.updated_at || task.created_at;
    const staleDays = daysSince(lastActivity, nowMs);
    if (['inprogress', 'in_review'].includes(task.status) && staleDays !== null && staleDays > 7) {
      score += 10;
      indicators.push({
        code: 'stale_activity',
        severity: 'low',
        detail: `No recorded task activity for ${staleDays} day(s) while status is ${task.status}.`,
      });
    }

    if (openDependents > 0 && ((days !== null && days <= 7) || task.status === 'blocked')) {
      score += 10;
      indicators.push({
        code: 'downstream_dependents',
        severity: 'medium',
        detail: `${openDependents} downstream task(s) depend on this task.`,
      });
    }

    if (estimated !== null && estimated > 0 && task.status !== 'blocked' && days !== null && days < 0 && actualHours === 0) {
      // Already reflected in overdue; this indicator only adds explanatory detail.
      indicators.push({
        code: 'no_effort_logged',
        severity: 'low',
        detail: 'No logged effort is recorded despite the passed due date.',
      });
    }

    const riskLevel = riskLevelForScore(score);
    allTaskLevels[riskLevel] += 1;
    if (!['medium', 'high'].includes(riskLevel)) continue;

    taskEntries.push({
      entityType: 'task',
      taskId: Number(task.id),
      title: task.title,
      status: task.status,
      priority: task.priority,
      dueDate: task.due_date ?? null,
      projectId: task.project_id ?? null,
      projectName: task.project_name ?? null,
      assignedTo: task.assigned_to ?? null,
      assigneeName: task.assignee_name ?? null,
      riskLevel,
      score,
      source: 'rules',
      deadline: {
        dueDate: task.due_date ?? null,
        daysUntilDue: days,
        overdueDays: days !== null && days < 0 ? -days : null,
      },
      dependencies: { open: openDeps, dependents: openDependents },
      effort: {
        estimatedHours: estimated,
        loggedHours: actualHours,
        remainingHours: estimated === null ? null : Math.max(0, round(estimated - actualHours, 1)),
      },
      lastActivityAt: lastActivity ?? null,
      indicators,
    });
  }

  taskEntries.sort((a, b) => b.score - a.score
    || (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9)
    || String(a.dueDate || '9999').localeCompare(String(b.dueDate || '9999'))
    || a.taskId - b.taskId);

  const projectEntries = [];
  const allProjectLevels = { high: 0, medium: 0, low: 0 };

  for (const project of projects) {
    const indicators = [];
    let score = 0;
    const endDays = project.end_date ? diffDays(project.end_date, asOfDate) : null;
    const total = Number(project.total_task_count || 0);
    const completed = Number(project.completed_task_count || 0);
    const open = Number(project.open_task_count || 0);
    const blocked = Number(project.blocked_task_count || 0);
    const overdue = Number(project.overdue_task_count || 0);
    const overdueMilestones = Number(project.overdue_milestone_count || 0);
    const totalMilestones = Number(project.total_milestone_count || 0);
    const completedMilestones = Number(project.completed_milestone_count || 0);
    const progress = total > 0 ? Math.round((completed / total) * 100) : 0;

    if (endDays !== null && endDays < 0) {
      score += 40;
      indicators.push({
        code: 'project_deadline_passed',
        severity: 'high',
        detail: `Project end date ${project.end_date} passed ${-endDays} day(s) ago while status is ${project.status}.`,
      });
    } else if (endDays !== null && endDays <= 7) {
      if (progress < 80) {
        score += 25;
        indicators.push({
          code: 'project_deadline_near',
          severity: 'medium',
          detail: `Project ends in ${endDays} day(s) with progress at ${progress}%.`,
        });
      }
    }

    if (project.status === 'on_hold' && open > 0) {
      score += 15;
      indicators.push({
        code: 'on_hold_with_open_work',
        severity: 'medium',
        detail: `Project is on hold while ${open} task(s) remain open.`,
      });
    }

    if (overdue > 0) {
      score += Math.min(30, 20 + 5 * (overdue - 1));
      indicators.push({
        code: 'overdue_tasks',
        severity: overdue >= 3 ? 'high' : 'medium',
        detail: `${overdue} open project task(s) are past their due date.`,
      });
    }

    if (blocked > 0) {
      score += Math.min(15, 8 * blocked);
      indicators.push({
        code: 'blocked_tasks',
        severity: blocked >= 2 ? 'medium' : 'low',
        detail: `${blocked} project task(s) are blocked.`,
      });
    }

    if (overdueMilestones > 0) {
      score += Math.min(20, 10 * overdueMilestones);
      indicators.push({
        code: 'overdue_milestones',
        severity: 'medium',
        detail: `${overdueMilestones} milestone(s) are past due.`,
      });
    }

    const riskLevel = riskLevelForScore(score);
    allProjectLevels[riskLevel] += 1;
    if (!['medium', 'high'].includes(riskLevel)) continue;

    projectEntries.push({
      entityType: 'project',
      projectId: Number(project.id),
      name: project.name,
      status: project.status,
      priority: project.priority,
      endDate: project.end_date ?? null,
      managerName: project.manager_name ?? null,
      riskLevel,
      score,
      source: 'rules',
      progress,
      counts: {
        totalTasks: total,
        completedTasks: completed,
        openTasks: open,
        blockedTasks: blocked,
        overdueTasks: overdue,
        totalMilestones,
        completedMilestones,
        overdueMilestones,
      },
      deadline: {
        endDate: project.end_date ?? null,
        daysUntilEnd: endDays,
      },
      indicators,
    });
  }

  projectEntries.sort((a, b) => b.score - a.score
    || a.projectId - b.projectId);

  return {
    asOfDate,
    source: 'deterministic_rules',
    methodology: 'Deterministic indicators from stored task dates, status, dependencies, estimated/logged effort, activity timestamps, project progress and overdue milestones. No model prediction is used.',
    tasks: taskEntries,
    projects: projectEntries,
    evaluated: { tasks: tasks.length, projects: projects.length },
    counts: { tasks: allTaskLevels, projects: allProjectLevels },
  };
}

// ─────────────────────────────── project summary ───────────────────────────────

function taskLine(task) {
  const pieces = [];
  if (task.assigned_to) pieces.push(`assignee: ${task.assignee_name || `user #${task.assigned_to}`}`);
  else pieces.push('unassigned');
  if (task.due_date) {
    const days = diffDays(task.due_date, task._asOfDate);
    const suffix = days === null
      ? ''
      : days < 0
        ? `, ${-days} day(s) overdue`
        : days === 0
          ? ', due today'
          : `, due in ${days} day(s)`;
    pieces.push(`due ${task.due_date}${suffix}`);
  }
  if (task.estimated_hours != null) pieces.push(`${task.estimated_hours} h estimated`);
  return `${task.title} — ${task.status}, ${task.priority} priority (${pieces.join('; ')}).`;
}

function localProjectSummary({ project, tasks = [], milestones = [], asOfDate = asOfToday(), focus = null, limitedTaskScope = false }) {
  const enriched = tasks.map((task) => ({ ...task, _asOfDate: asOfDate }));
  const completed = enriched
    .filter((task) => ['completed', 'done'].includes(task.status))
    .sort((a, b) => String(b.completed_at || b.updated_at || '').localeCompare(String(a.completed_at || a.updated_at || '')));
  const open = enriched
    .filter((task) => !['completed', 'done', 'cancelled'].includes(task.status))
    .sort((a, b) => (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9)
      || String(a.due_date || '9999-12-31').localeCompare(String(b.due_date || '9999-12-31'))
      || Number(a.id) - Number(b.id));

  const completedWork = [];
  if (completed.length) {
    completed.slice(0, 5).forEach((task) => {
      const when = task.completed_at || task.updated_at;
      const effort = task.estimated_hours != null ? `, ${task.estimated_hours} h estimated` : '';
      completedWork.push(clip(`${task.title} — completed${when ? ` ${String(when).slice(0, 10)}` : ''} (${task.priority} priority${effort}).`, 500));
    });
  } else if (Number(project.completed_task_count || 0) > 0) {
    completedWork.push(`Project records show ${project.completed_task_count} completed task(s), but none are visible in your current task scope.`);
  } else {
    completedWork.push('No tasks are recorded as completed yet.');
  }

  const pendingTasks = [];
  if (open.length) {
    open.slice(0, 8).forEach((task) => pendingTasks.push(clip(taskLine(task), 500)));
  } else if (Number(project.open_task_count || 0) > 0) {
    pendingTasks.push(`Project records show ${project.open_task_count} open task(s), but none are visible in your current task scope.`);
  } else {
    pendingTasks.push('No pending tasks are recorded.');
  }

  const blockers = [];
  const overdueTasks = [];
  const blockedTasks = [];
  const dependencyBlocked = [];
  const unassignedOpen = open.filter((task) => !task.assigned_to);
  for (const task of open) {
    const days = task.due_date ? diffDays(task.due_date, asOfDate) : null;
    const reasons = [];
    if (task.status === 'blocked') {
      reasons.push('status is blocked');
      blockedTasks.push(task);
    }
    if (days !== null && days < 0) {
      reasons.push(`overdue by ${-days} day(s)`);
      overdueTasks.push(task);
    }
    if (Number(task.open_dependencies || 0) > 0) {
      reasons.push(`${task.open_dependencies} unfinished prerequisite(s)`);
      dependencyBlocked.push(task);
    }
    if (reasons.length) {
      blockers.push(clip(`${task.title} — ${reasons.join('; ')}.`, 500));
    }
  }
  if (!blockers.length) {
    blockers.push('No blocked, overdue, or dependency-blocked tasks were detected in the visible task scope.');
  }

  const total = Number(project.total_task_count || 0);
  const completedCount = Number(project.completed_task_count || 0);
  const openCount = Number(project.open_task_count || 0);
  const progress = Number(project.progress ?? (total > 0 ? Math.round((completedCount / total) * 100) : 0));
  const endDays = project.end_date ? diffDays(project.end_date, asOfDate) : null;

  const milestoneList = Array.isArray(milestones) ? milestones : [];
  const milestonesCompleted = milestoneList.filter((m) => m.status === 'completed').length;
  const overdueMilestones = milestoneList.filter((m) => m.due_date && diffDays(m.due_date, asOfDate) < 0 && m.status !== 'completed' && m.status !== 'cancelled');
  const upcomingMilestones = milestoneList
    .filter((m) => m.status !== 'completed' && m.status !== 'cancelled' && m.due_date && diffDays(m.due_date, asOfDate) >= 0)
    .sort((a, b) => String(a.due_date).localeCompare(String(b.due_date)));

  const reportParts = [
    `${project.name} is ${project.status} with ${project.priority} priority and ${progress}% progress (${completedCount} of ${total} non-cancelled task(s) completed; ${openCount} open).`,
  ];

  if (project.end_date) {
    if (endDays < 0) reportParts.push(`The project end date ${project.end_date} passed ${-endDays} day(s) ago.`);
    else if (endDays === 0) reportParts.push(`The project end date is today (${project.end_date}).`);
    else reportParts.push(`The project end date is ${project.end_date} (${endDays} day(s) remaining).`);
  } else {
    reportParts.push('No project end date is recorded.');
  }

  if (milestoneList.length) {
    let milestoneText = `Milestones: ${milestonesCompleted} of ${milestoneList.length} completed`;
    if (overdueMilestones.length) milestoneText += `; ${overdueMilestones.length} overdue`;
    if (upcomingMilestones.length) milestoneText += `; next up is "${upcomingMilestones[0].name}" due ${upcomingMilestones[0].due_date}`;
    reportParts.push(`${milestoneText}.`);
  } else {
    reportParts.push('No milestones are recorded for the project.');
  }

  const visibleOverdue = overdueTasks.length;
  const visibleBlocked = blockedTasks.length;
  reportParts.push(
    `Visible task scope: ${enriched.length} task detail record(s) available (${visibleOverdue} overdue, ${visibleBlocked} blocked, ${unassignedOpen.length} unassigned open).`
  );
  if (limitedTaskScope) {
    reportParts.push('Task detail is limited to tasks visible to you; project totals are aggregate records.');
  }
  if (focus) reportParts.push(`Requested focus: ${clip(focus, 200)}.`);

  const nextActions = [];
  if (overdueTasks.length) nextActions.push('Resolve or formally re-baseline overdue tasks and communicate the revised dates.');
  if (blockedTasks.length) nextActions.push('Assign owners to unblock blocked tasks and escalate any external blockers.');
  if (dependencyBlocked.length) nextActions.push('Sequence unfinished prerequisite tasks before dependent work continues.');
  if (unassignedOpen.length) nextActions.push(`Assign owners to ${unassignedOpen.length} unassigned open task(s).`);
  if (overdueMilestones.length) nextActions.push('Re-plan overdue milestones with the project manager and stakeholders.');
  if (upcomingMilestones.length && endDays !== null && endDays <= 14) {
    nextActions.push(`Confirm readiness for "${clip(upcomingMilestones[0].name, 120)}" and the approaching project deadline.`);
  }
  if (project.end_date && endDays !== null && endDays <= 7 && progress < 100) {
    nextActions.push('Review remaining scope against the project deadline and agree on cuts or schedule changes.');
  }
  if (!open.length && total > 0) {
    nextActions.push('Review completion criteria with stakeholders and close out the project if accepted.');
  } else if (!nextActions.length) {
    nextActions.push('Review open tasks in the next stand-up, confirm priorities and keep due dates current.');
  }
  if (focus && nextActions.length < 6) {
    nextActions.push(`Review the requested focus (${clip(focus, 100)}) at the next project check-in.`);
  }

  return {
    completedWork: completedWork.map((line) => clip(line, 500)).slice(0, 10),
    pendingTasks: pendingTasks.slice(0, 12),
    blockers: blockers.slice(0, 10),
    progressReport: clip(reportParts.join(' '), 3000),
    suggestedNextActions: [...new Set(nextActions)].slice(0, 8).map((line) => clip(line, 500)),
  };
}

// ─────────────────────────────── workload ───────────────────────────────

const GENERIC_TITLE_WORDS = new Set([
  'senior', 'junior', 'lead', 'principal', 'staff', 'manager', 'director', 'head',
  'engineer', 'developer', 'designer', 'analyst', 'specialist', 'officer', 'assistant',
  'coordinator', 'consultant', 'product', 'software', 'team', 'and', 'the', 'for', 'with',
]);

function keywords(text) {
  return String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 3 && !['the', 'and', 'for', 'with', 'this', 'that', 'from', 'into', 'task', 'project', 'work', 'support'].includes(word));
}

function skillKeywords(jobTitle) {
  return keywords(jobTitle).filter((word) => !GENERIC_TITLE_WORDS.has(word));
}

function normalizeSkill(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/\b(front-?end|frontend)\b/g, 'frontend')
    .replace(/\b(back-?end|backend)\b/g, 'backend')
    .replace(/\b(full-?stack|fullstack)\b/g, 'fullstack')
    .replace(/\b(devops|site reliability)\b/g, 'devops')
    .replace(/\b(qa|quality assurance)\b/g, 'qa')
    .replace(/\b(db|database)\b/g, 'data');
}

function candidateSnapshot(candidate) {
  const capacityRaw = candidate.capacityHoursPerWeek;
  const capacityConfigured = capacityRaw !== null && capacityRaw !== undefined && Number.isFinite(Number(capacityRaw));
  const capacity = capacityConfigured ? Number(capacityRaw) : 40;
  const openEstimatedHours = round(Number(candidate.openEstimatedHours || 0), 1);
  const availableHours = round(Math.max(0, capacity - openEstimatedHours), 1);
  const utilizationPercent = capacity > 0 ? round((openEstimatedHours / capacity) * 100, 1) : 100;
  const actualWeekHours = round(Number(candidate.actualWeekMinutes || 0) / 60, 1);
  return {
    userId: Number(candidate.userId),
    name: candidate.name,
    jobTitle: candidate.jobTitle ?? null,
    role: candidate.role,
    departmentId: candidate.departmentId == null ? null : Number(candidate.departmentId),
    departmentName: candidate.departmentName ?? null,
    projectRole: candidate.projectRole ?? null,
    capacityConfigured,
    capacityHoursPerWeek: capacity,
    openTasks: Number(candidate.openTasks || 0),
    unestimatedOpenTasks: Number(candidate.unestimatedOpenTasks || 0),
    openEstimatedHours,
    availableHours,
    utilizationPercent,
    actualWeekHours,
    overdueTasks: Number(candidate.overdueTasks || 0),
    overloaded: utilizationPercent > 100,
  };
}

function taskDemand(task) {
  const hasEstimate = task.estimatedHours !== null && task.estimatedHours !== undefined && Number(task.estimatedHours) > 0;
  return {
    hours: hasEstimate ? round(Number(task.estimatedHours), 1) : 4,
    assumed: !hasEstimate,
  };
}

function localWorkloadPlan({ tasks = [], candidates = [], project = null, maxTasks = 12, forceAllTasks = false }) {
  const snapshots = candidates
    .map(candidateSnapshot)
    .filter((snapshot) => snapshot.projectRole !== 'viewer' && snapshot.role !== 'viewer');
  const byUser = new Map(snapshots.map((snapshot) => [snapshot.userId, snapshot]));

  const normalizedTasks = tasks.map((task) => ({
    id: Number(task.id),
    title: task.title,
    description: task.description || '',
    tags: task.tags || null,
    priority: task.priority,
    status: task.status,
    dueDate: task.dueDate ?? task.due_date ?? null,
    estimatedHours: task.estimatedHours ?? task.estimated_hours ?? null,
    projectId: task.projectId ?? task.project_id ?? null,
    projectName: task.projectName ?? task.project_name ?? null,
    assignedTo: task.assignedTo ?? task.assigned_to ?? null,
    assigneeName: task.assigneeName ?? task.assignee_name ?? null,
  }));

  const relevant = normalizedTasks.filter((task) => {
    if (forceAllTasks || !task.assignedTo) return true;
    const current = byUser.get(Number(task.assignedTo));
    return Boolean(current && current.overloaded);
  });

  relevant.sort((a, b) => {
    const aUnassigned = a.assignedTo ? 1 : 0;
    const bUnassigned = b.assignedTo ? 1 : 0;
    return aUnassigned - bUnassigned
      || (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9)
      || String(a.dueDate || '9999-12-31').localeCompare(String(b.dueDate || '9999-12-31'))
      || a.id - b.id;
  });

  const selectedTasks = relevant.slice(0, maxTasks);
  const taskPlans = [];

  for (const task of selectedTasks) {
    const demand = taskDemand(task);
    const taskKeywords = new Set(keywords(`${task.title} ${task.description} ${task.tags || ''}`).map(normalizeSkill));
    const currentAssignee = task.assignedTo ? byUser.get(Number(task.assignedTo)) : null;

    const eligible = snapshots.map((candidate) => {
      let score = 0;
      const reasons = [];

      if (candidate.availableHours >= demand.hours) score += 30;
      else if (candidate.availableHours > 0) score += 15 * (candidate.availableHours / demand.hours);

      if (candidate.utilizationPercent <= 50) score += 15;
      else if (candidate.utilizationPercent <= 75) score += 10;
      else if (candidate.utilizationPercent <= 100) score += 3;
      else score -= 20;

      if (candidate.projectRole === 'lead') score += 14;
      else if (candidate.projectRole === 'member') score += 12;
      else if (candidate.projectRole === 'manager') score += 8;

      if (project && project.departmentId != null && candidate.departmentId === Number(project.departmentId)) {
        score += 6;
      }

      const candidateSkills = new Set([
        ...skillKeywords(candidate.jobTitle),
        ...skillKeywords(candidate.departmentName),
      ].map(normalizeSkill));
      const shared = [...taskKeywords].filter((word) => candidateSkills.has(word));
      if (shared.length) score += Math.min(18, 6 * shared.length);

      const isCurrent = task.assignedTo && Number(task.assignedTo) === candidate.userId;
      if (isCurrent) score += 4;
      score -= Math.min(10, 2 * candidate.overdueTasks);
      if (candidate.actualWeekHours > candidate.capacityHoursPerWeek) score -= 5;

      score = Math.max(0, Math.min(100, Math.round(score)));

      reasons.push(
        `Available capacity: ${candidate.availableHours} of ${candidate.capacityHoursPerWeek} h/week; open assigned estimates total ${candidate.openEstimatedHours} h (${candidate.utilizationPercent}% utilized).`
      );
      if (candidate.projectRole) reasons.push(`${candidate.projectRole} on the project team.`);
      if (project && project.departmentId != null && candidate.departmentId === Number(project.departmentId)) {
        reasons.push('Located in the same department as the project.');
      }
      if (shared.length && candidate.jobTitle) {
        reasons.push(`Job title "${candidate.jobTitle}" shares task keywords: ${shared.slice(0, 4).join(', ')}.`);
      }
      if (isCurrent) reasons.push('Currently assigned; retaining ownership avoids a handoff.');
      if (candidate.overloaded) {
        reasons.push('Currently over capacity; adding this task would increase overload.');
      } else if (candidate.availableHours <= 0) {
        reasons.push('No spare capacity under the current open-task estimate.');
      } else if (candidate.availableHours < demand.hours) {
        reasons.push(`Spare capacity covers only part of the estimated ${demand.hours} h effort.`);
      }
      if (candidate.overdueTasks > 0) reasons.push(`Has ${candidate.overdueTasks} overdue task(s).`);
      if (candidate.actualWeekHours > candidate.capacityHoursPerWeek) {
        reasons.push(`Already logged ${candidate.actualWeekHours} h this week, above weekly capacity.`);
      }
      if (demand.assumed) reasons.push('Task has no estimate; a 4 h planning placeholder was used.');

      return { ...candidate, score, reasons, taskFitHours: demand.hours };
    });

    eligible.sort((a, b) => b.score - a.score
      || b.availableHours - a.availableHours
      || String(a.name).localeCompare(String(b.name)));

    if (!eligible.length) continue;

    taskPlans.push({
      task,
      currentAssignee: currentAssignee ? { ...currentAssignee, reasons: undefined } : null,
      demand,
      eligible,
    });
  }

  const estimatedAssumption = taskPlans.some((plan) => plan.demand.assumed);
  const assumptions = [
    'Capacity uses each employee\'s configured weekly hours and the sum of estimated hours on all open assigned tasks; it is not time-phased to the selected week.',
    'Recorded skills are not stored separately, so job-title and department keywords are used as a labelled proxy for matching task keywords.',
    'Suggestions are advisory; this analysis never assigns or reassigns employees.',
  ];
  if (project) assumptions.push('Candidates are active members of the selected project (project viewers are excluded from execution suggestions).');
  else assumptions.push('Candidates are active non-viewer employees across the organisation.');
  if (estimatedAssumption) assumptions.push('Tasks without an estimated effort are counted as a 4-hour planning placeholder during ranking.');
  if (snapshots.some((snapshot) => !snapshot.capacityConfigured)) {
    assumptions.push('An employee without a configured weekly capacity was treated as 40 hours per week.');
  }

  return {
    snapshots,
    snapshotsByUser: byUser,
    taskPlans,
    relevantTaskCount: relevant.length,
    reviewedTaskCount: normalizedTasks.length,
    omittedTaskCount: Math.max(0, relevant.length - selectedTasks.length),
    assumptions,
  };
}

function workloadSummary(plan, project) {
  const scopeLabel = project ? `project "${project.name}"` : 'the organisation';
  if (!plan.taskPlans.length) {
    return clip(
      `No allocation changes are suggested for ${scopeLabel}. ${plan.reviewedTaskCount} open task(s) were reviewed: tasks are either already assigned to employees within capacity or no eligible candidates are available.`,
      2000
    );
  }
  return clip(
    `Rule-based allocation suggestions were generated for ${plan.taskPlans.length} of ${plan.reviewedTaskCount} reviewed open task(s) in ${scopeLabel}, using ${plan.snapshots.length} eligible candidate(s). Candidates are ranked by spare capacity, utilization, project role, department alignment and job-title keyword matches. These are suggestions only; no tasks were reassigned.`,
    2000
  );
}

function localWorkloadRecommendations({ tasks, candidates, project = null, weekStart, weekEnd, maxTasks = 12, forceAllTasks = false }) {
  const plan = localWorkloadPlan({ tasks, candidates, project, maxTasks, forceAllTasks });
  const recommendations = plan.taskPlans.map((item) => ({
    taskId: item.task.id,
    taskTitle: item.task.title,
    taskPriority: item.task.priority,
    taskStatus: item.task.status,
    projectId: item.task.projectId,
    projectName: item.task.projectName,
    currentAssigneeId: item.task.assignedTo ?? null,
    currentAssigneeName: item.task.assigneeName ?? null,
    currentAssigneeOverloaded: Boolean(item.currentAssignee?.overloaded),
    estimatedEffortHours: item.demand.hours,
    estimatedEffortAssumed: item.demand.assumed,
    suggestions: item.eligible.slice(0, 3).map((candidate) => ({
      userId: candidate.userId,
      name: candidate.name,
      jobTitle: candidate.jobTitle,
      role: candidate.role,
      departmentName: candidate.departmentName,
      projectRole: candidate.projectRole,
      capacityHoursPerWeek: candidate.capacityHoursPerWeek,
      openTasks: candidate.openTasks,
      openEstimatedHours: candidate.openEstimatedHours,
      availableHours: candidate.availableHours,
      utilizationPercent: candidate.utilizationPercent,
      actualWeekHours: candidate.actualWeekHours,
      overdueTasks: candidate.overdueTasks,
      score: candidate.score,
      reasons: candidate.reasons.slice(0, 8),
    })),
  }));

  return {
    summary: workloadSummary(plan, project),
    week: { start: weekStart ?? null, end: weekEnd ?? null },
    assumptions: plan.assumptions,
    reviewed: {
      openTasks: plan.reviewedTaskCount,
      tasksNeedingAttention: plan.relevantTaskCount,
      tasksWithRecommendations: recommendations.length,
      omittedTasks: plan.omittedTaskCount,
      candidatePool: plan.snapshots.length,
    },
    recommendations,
  };
}

module.exports = {
  asOfToday,
  diffDays,
  PRIORITY_RANK,
  localTaskGeneration,
  localPriorityRecommendation,
  buildPrioritySignals,
  localRuleRisk,
  localProjectSummary,
  localWorkloadPlan,
  localWorkloadRecommendations,
  workloadSummary,
  clip,
};
