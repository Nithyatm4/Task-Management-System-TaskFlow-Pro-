// ============================================================
// TaskFlow Pro - Phase 10 AI Assistant shared UI helpers
// ------------------------------------------------------------
// Renders recommendation details, lifecycle warnings, review
// controls and advisory-only sections. Loaded after api.js,
// icons.js and layout.js.
// ============================================================

window.AiUI = (function () {
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  function fmtDate(value) {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
  }

  function num(value, suffix = '') {
    if (value === null || value === undefined || Number.isNaN(Number(value))) return '—';
    return `${Number(value).toLocaleString(undefined, { maximumFractionDigits: 1 })}${suffix}`;
  }

  const KIND_LABELS = {
    task_generation: ['Task plan generation', 'list'],
    priority: ['Priority recommendation', 'zap'],
    deadline_risk: ['Deadline risk analysis', 'alert-circle'],
    workload: ['Workload recommendations', 'users'],
    summary: ['Project summary', 'file-text'],
  };

  function kindMeta(kind) {
    return KIND_LABELS[kind] || [String(kind || 'Recommendation'), 'clipboard-list'];
  }

  function kindLabel(kind) {
    return kindMeta(kind)[0];
  }

  function statusBadge(status) {
    const map = {
      pending: ['badge-medium', 'Awaiting human review'],
      accepted: ['badge-todo', 'Accepted'],
      rejected: ['badge-high', 'Rejected'],
      applied: ['badge-done', 'Applied'],
    };
    const [cls, label] = map[status] || ['badge-low', status || 'Unknown'];
    return `<span class="badge ${cls}">${esc(label)}</span>`;
  }

  function sourceBadge(source, legacy) {
    if (legacy || source === 'legacy_seed') {
      return `<span class="badge ai-source-badge ai-source-legacy">${icon('archive', 11)} Legacy / demo format</span>`;
    }
    if (source === 'external_ai') {
      return `<span class="badge ai-source-badge ai-source-external">${icon('zap', 11)} External AI output</span>`;
    }
    return `<span class="badge ai-source-badge ai-source-local">${icon('gauge', 11)} Local rule engine — not AI</span>`;
  }

  function priorityPill(priority) {
    const map = {
      critical: 'badge-high',
      high: 'badge-high',
      medium: 'badge-medium',
      low: 'badge-low',
    };
    return `<span class="badge ${map[priority] || 'badge-todo'}">${esc(priority || 'unspecified')}</span>`;
  }

  function riskBadge(level) {
    if (level === 'high') return '<span class="badge badge-high">High risk</span>';
    if (level === 'medium') return '<span class="badge badge-medium">Medium risk</span>';
    if (level === 'low') return '<span class="badge badge-low">Low risk</span>';
    if (level === 'not_flagged') return '<span class="badge badge-low">Not flagged by rules</span>';
    return `<span class="badge badge-low">${esc(level || 'Unknown')}</span>`;
  }

  function listBlock(title, items) {
    const arr = Array.isArray(items) ? items : [];
    return `<div class="ai-text-block">
      <h5>${esc(title)}</h5>
      ${arr.length
        ? `<ul class="ai-text-list">${arr.map((item) => `<li>${esc(typeof item === 'string' ? item : JSON.stringify(item))}</li>`).join('')}</ul>`
        : '<p class="text-muted ai-small">None recorded.</p>'}
    </div>`;
  }

  function renderTaskPlan(rec, opts) {
    if (rec.result && Array.isArray(rec.result.raw)) return renderRaw(rec, opts);
    const suggestions = Array.isArray(rec.result?.suggestions) ? rec.result.suggestions : [];
    if (!suggestions.length) {
      return '<p class="text-muted">No task suggestions were returned. Generate a new plan with a clearer description.</p>';
    }
    const canSelect = opts.selectable !== false && rec.structured && rec.status === 'accepted';
    const cards = suggestions.map((item) => `
      <div class="ai-suggestion-card">
        <label class="ai-suggestion-head">
          ${canSelect ? `<input type="checkbox" class="ai-ref-check" value="${esc(item.ref)}" checked />` : ''}
          <span class="ai-ref-pill">${esc(item.ref)}</span>
          <strong>${esc(item.title)}</strong>
          ${priorityPill(item.priority)}
          <span class="ai-hours">${num(item.estimatedHours, ' h')}</span>
        </label>
        <p class="ai-suggestion-desc">${esc(item.description || '')}</p>
        ${item.dueDate ? `<p class="ai-meta-line">${icon('calendar', 11)} Due ${esc(item.dueDate)}</p>` : ''}
        ${(item.subtasks || []).length
          ? `<div class="ai-subtasks"><span class="ai-mini-title">Subtasks</span>
              <ul>${item.subtasks.map((s) => `<li>${esc(s.title)} <span class="text-muted">— ${num(s.estimatedHours, ' h')}</span></li>`).join('')}</ul>
            </div>`
          : ''}
        ${(item.dependsOn || []).length
          ? `<p class="ai-meta-line">${icon('columns', 11)} Depends on ${item.dependsOn.map((ref) => `<span class="ai-ref-pill ai-ref-small">${esc(ref)}</span>`).join(' ')}</p>`
          : '<p class="ai-meta-line text-muted">No prerequisites suggested.</p>'}
      </div>`).join('');

    const application = rec.application;
    const appliedBlock = application
      ? `<div class="ai-applied-box">
          <strong>${icon('check-circle', 14)} Applied to project</strong>
          <p class="ai-small">Created ${num(application.taskCount)} task(s), ${num(application.subtaskCount)} subtask(s) and ${num(application.dependencyCount)} dependency link(s). New tasks are unassigned and start in <code>todo</code>.</p>
          <div class="ai-created-links">
            ${(application.createdTasks || []).map((t) => `
              <a class="btn btn-sm btn-secondary" href="/pages/task-detail.html?id=${t.taskId}">${icon('external-link', 12)} ${esc(t.title || `Task #${t.taskId}`)}</a>
              ${(t.subtaskIds || []).length ? `<span class="text-muted ai-small">${t.subtaskIds.length} subtask(s)</span>` : ''}
            `).join('')}
          </div>
        </div>`
      : '';
    const hint = rec.status === 'accepted' && rec.structured
      ? '<p class="ai-hint">Select the suggestions you want to apply. Dependencies must stay selected together. Nothing is created until you click Apply.</p>'
      : '';
    return `<div class="ai-suggestions">${hint}${cards}${appliedBlock}</div>`;
  }

  function renderPriority(rec, opts) {
    const result = rec.result || {};
    const explanation = Array.isArray(result.explanation)
      ? result.explanation
      : (result.explanation ? [String(result.explanation)] : []);
    const signals = result.signals || {};
    const isExternal = result.analysisMethod === 'external_ai';
    const ruleBaseline = result.ruleBaseline;
    const application = rec.application;
    return `
      <div class="ai-priority-top">
        <div class="ai-priority-box">
          <span class="ai-mini-title">Current priority</span>
          ${priorityPill(result.currentPriority)}
        </div>
        <div class="ai-arrow">${icon('arrow-right', 18)}</div>
        <div class="ai-priority-box ai-priority-suggested">
          <span class="ai-mini-title">Suggested priority</span>
          ${priorityPill(result.suggestedPriority)}
        </div>
        <div class="ai-priority-meta">
          ${result.changeRecommended
            ? '<span class="badge badge-medium">Change recommended</span>'
            : '<span class="badge badge-done">Keep current priority</span>'}
          <span class="ai-small text-muted">Rule score ${num(result.score)} / 10</span>
        </div>
      </div>
      <div class="ai-method-note ${isExternal ? 'ai-method-ai' : 'ai-method-local'}">
        ${isExternal
          ? `${icon('zap', 12)} Suggested priority and explanation came from the external AI provider. The deterministic baseline is shown separately below.`
          : `${icon('gauge', 12)} Generated by deterministic priority rules, not an AI model.`}
      </div>
      ${listBlock('Explanation', explanation)}
      ${ruleBaseline ? `<div class="ai-baseline-box">
        <span class="ai-mini-title">Deterministic rule baseline</span>
        <p class="ai-small">${priorityPill(ruleBaseline.suggestedPriority)} Score ${num(ruleBaseline.score)} — ${esc(ruleBaseline.explanation)}</p>
      </div>` : ''}
      <div class="ai-signal-grid">
        <div><span>Status</span><strong>${esc(signals.status || '—')}</strong></div>
        <div><span>Due date</span><strong>${esc(signals.dueDate || 'No due date')}</strong></div>
        <div><span>Days until due</span><strong>${signals.daysUntilDue == null ? '—' : esc(signals.daysUntilDue)}</strong></div>
        <div><span>Overdue days</span><strong>${signals.overdueDays == null ? '—' : esc(signals.overdueDays)}</strong></div>
        <div><span>Estimated hours</span><strong>${signals.estimatedHours == null ? '—' : esc(signals.estimatedHours) + ' h'}</strong></div>
        <div><span>Open prerequisites</span><strong>${esc(signals.openDependencies ?? 0)}</strong></div>
        <div><span>Open dependents</span><strong>${esc(signals.openDependents ?? 0)}</strong></div>
        <div><span>Project</span><strong>${esc(signals.project?.name || '—')}${signals.project?.priority ? ` · ${esc(signals.project.priority)}` : ''}${signals.project?.progress != null ? ` · ${esc(signals.project.progress)}%` : ''}</strong></div>
      </div>
      ${application ? `<div class="ai-applied-box">
        <strong>${icon('check-circle', 14)} Priority applied</strong>
        <p class="ai-small">Task priority changed from ${priorityPill(application.previousPriority)} to ${priorityPill(application.newPriority)}${application.changed ? '' : ' (it was already set to this value)'}.</p>
      </div>` : ''}`;
  }

  function renderRisk(rec) {
    const result = rec.result || {};
    const rules = result.ruleBased || null;
    const ai = result.aiPredictions || null;

    const ruleTaskRows = rules && Array.isArray(rules.tasks) && rules.tasks.length
      ? rules.tasks.map((item) => `
          <tr>
            <td><a href="/pages/task-detail.html?id=${item.taskId}">${esc(item.title)}</a>
              <div class="ai-small text-muted">${esc(item.projectName || '')}${item.assigneeName ? ` · ${esc(item.assigneeName)}` : ''}</div></td>
            <td>${riskBadge(item.riskLevel)}</td>
            <td>${num(item.score)}</td>
            <td>${esc(item.dueDate || '—')}${item.deadline?.overdueDays ? `<div class="ai-small" style="color:#b91c1c">${esc(item.deadline.overdueDays)} day(s) overdue</div>` : ''}</td>
            <td><ul class="ai-indicator-list">${(item.indicators || []).map((ind) => `<li><strong>${esc(ind.code.replace(/_/g, ' '))}:</strong> ${esc(ind.detail)}</li>`).join('')}</ul></td>
          </tr>`).join('')
      : '';
    const ruleProjectRows = rules && Array.isArray(rules.projects) && rules.projects.length
      ? rules.projects.map((item) => `
          <tr>
            <td><a href="/pages/project-detail.html?id=${item.projectId}">${esc(item.name)}</a>
              <div class="ai-small text-muted">${esc(item.status || '')}${item.managerName ? ` · ${esc(item.managerName)}` : ''}</div></td>
            <td>${riskBadge(item.riskLevel)}</td>
            <td>${num(item.score)}</td>
            <td>${esc(item.endDate || '—')}</td>
            <td>${num(item.progress, '%')} (${num(item.counts?.completedTasks)}/${num(item.counts?.totalTasks)})</td>
            <td><ul class="ai-indicator-list">${(item.indicators || []).map((ind) => `<li><strong>${esc(ind.code.replace(/_/g, ' '))}:</strong> ${esc(ind.detail)}</li>`).join('')}</ul></td>
          </tr>`).join('')
      : '';

    const aiPredictions = ai && Array.isArray(ai.predictions) ? ai.predictions : [];
    let aiSection;
    if (ai && ai.source === 'external_ai' && ai.status === 'available') {
      aiSection = `
        <div class="ai-ai-status ai-ai-status-active">${icon('zap', 13)} External AI predictions — model estimates, not deterministic rules</div>
        ${aiPredictions.length ? `<div class="table-wrapper"><table>
          <thead><tr><th>Entity</th><th>AI risk</th><th>Confidence</th><th>Why the model flagged it</th><th>Rule-based indicator</th></tr></thead>
          <tbody>${aiPredictions.map((item) => `
            <tr>
              <td><strong>${esc(item.name || `${item.entityType} #${item.entityId}`)}</strong>
                <div class="ai-small text-muted">${esc(item.entityType)} #${esc(item.entityId)}</div></td>
              <td>${riskBadge(item.riskLevel)}</td>
              <td>${num(Math.round(Number(item.confidence || 0) * 100), '%')}</td>
              <td>${esc(item.explanation)}<div class="ai-small text-muted">Suggested action: ${esc(item.suggestedAction)}</div></td>
              <td>${riskBadge(item.ruleRiskLevel)}</td>
            </tr>`).join('')}</tbody>
        </table></div>` : '<p class="text-muted ai-small">The provider returned no AI predictions for the authorised scope.</p>'}`;
    } else {
      aiSection = `<div class="ai-ai-status ai-ai-status-off">${icon('shield-check', 13)} ${esc(ai?.notice || 'No external AI predictions were generated.')}</div>`;
    }

    return `
      <div class="ai-risk-stack">
        <section class="ai-risk-panel ai-risk-rules">
          <div class="ai-risk-panel-head">
            <h5>${icon('shield-check', 15)} Rule-based indicators</h5>
            <span class="badge ai-source-badge ai-source-local">Deterministic rules — not AI</span>
          </div>
          <p class="ai-small text-muted">${esc(rules?.methodology || 'Rule-based indicators computed from stored task and project records.')}${result.asOfDate ? ` Analysis date: ${esc(result.asOfDate)}.` : ''}</p>
          ${rules ? `<div class="ai-risk-counts">
            <span>Evaluated: ${num(rules.evaluated?.tasks)} task(s), ${num(rules.evaluated?.projects)} project(s)</span>
            <span>Flagged: ${num(rules.tasks?.length)} task(s), ${num(rules.projects?.length)} project(s)</span>
          </div>
          <h6 class="ai-subhead">Rule-flagged tasks</h6>
          ${ruleTaskRows
            ? `<div class="table-wrapper"><table><thead><tr><th>Task</th><th>Rule risk</th><th>Score</th><th>Due</th><th>Indicators</th></tr></thead><tbody>${ruleTaskRows}</tbody></table></div>`
            : '<p class="text-muted ai-small">No tasks currently meet the medium/high rule-risk threshold.</p>'}
          <h6 class="ai-subhead">Rule-flagged projects</h6>
          ${ruleProjectRows
            ? `<div class="table-wrapper"><table><thead><tr><th>Project</th><th>Rule risk</th><th>Score</th><th>End date</th><th>Progress</th><th>Indicators</th></tr></thead><tbody>${ruleProjectRows}</tbody></table></div>`
            : '<p class="text-muted ai-small">No projects currently meet the medium/high rule-risk threshold.</p>'}`
            : '<p class="text-muted">No rule-based section is stored in this recommendation.</p>'}
        </section>
        <section class="ai-risk-panel ai-risk-ai">
          <div class="ai-risk-panel-head">
            <h5>${icon('zap', 15)} AI predictions</h5>
            ${ai && ai.source === 'external_ai'
              ? '<span class="badge ai-source-badge ai-source-external">External AI — model estimates</span>'
              : '<span class="badge ai-source-badge ai-source-legacy">Not generated</span>'}
          </div>
          ${ai?.model ? `<p class="ai-small text-muted">Model: ${esc(ai.model)}</p>` : ''}
          ${aiSection}
        </section>
      </div>`;
  }

  function renderSummary(rec) {
    const r = rec.result || {};
    const hasShape = Array.isArray(r.completedWork) || Array.isArray(r.pendingTasks) || Array.isArray(r.blockers) || r.progressReport;
    if (!hasShape) return renderRaw(rec);
    return `
      <div class="ai-summary-report">
        <div class="ai-report-card">
          <h5>${icon('file-text', 14)} Progress report</h5>
          <p>${esc(r.progressReport || 'No progress report returned.')}</p>
        </div>
        <div class="ai-report-grid">
          ${listBlock('Completed work', r.completedWork)}
          ${listBlock('Pending tasks', r.pendingTasks)}
          ${listBlock('Blockers & risks', r.blockers)}
          ${listBlock('Suggested next actions', r.suggestedNextActions)}
        </div>
      </div>`;
  }

  function renderWorkload(rec) {
    const r = rec.result || {};
    const recs = Array.isArray(r.recommendations) ? r.recommendations : [];
    return `
      <div class="ai-advisory-banner">${icon('users', 14)} Advisory only: workload recommendations never reassign tasks or change rosters. A manager must make any assignment manually.</div>
      ${r.summary ? `<p class="ai-workload-summary">${esc(r.summary)}</p>` : ''}
      ${r.week?.start ? `<p class="ai-small text-muted">Capacity week: ${esc(r.week.start)} → ${esc(r.week.end || '—')}</p>` : ''}
      ${r.reviewed ? `<div class="ai-risk-counts">
        <span>Reviewed open tasks: ${num(r.reviewed.openTasks)}</span>
        <span>Tasks needing attention: ${num(r.reviewed.tasksNeedingAttention)}</span>
        <span>With suggestions: ${num(r.reviewed.tasksWithRecommendations)}</span>
        <span>Omitted: ${num(r.reviewed.omittedTasks)}</span>
        <span>Candidate pool: ${num(r.reviewed.candidatePool)}</span>
      </div>` : ''}
      ${Array.isArray(r.assumptions) && r.assumptions.length
        ? `<div class="ai-assumptions"><span class="ai-mini-title">Assumptions and data limits</span><ul>${r.assumptions.map((a) => `<li>${esc(a)}</li>`).join('')}</ul></div>`
        : ''}
      ${recs.length ? recs.map((item) => `
        <div class="ai-workload-card">
          <div class="ai-workload-head">
            <a href="/pages/task-detail.html?id=${item.taskId}" class="ai-workload-task"><strong>${esc(item.taskTitle || `Task #${item.taskId}`)}</strong></a>
            ${priorityPill(item.taskPriority)}
            ${item.projectName ? `<span class="ai-small text-muted">${esc(item.projectName)}</span>` : ''}
            <span class="ai-small text-muted">Est. effort ${num(item.estimatedEffortHours, ' h')}${item.estimatedEffortAssumed ? ' (assumed)' : ''}</span>
          </div>
          <p class="ai-small text-muted">Current assignee: ${esc(item.currentAssigneeName || 'Unassigned')}${item.currentAssigneeOverloaded ? ' — currently overloaded' : ''}</p>
          ${(item.suggestions || []).length ? `<div class="ai-candidate-list">${item.suggestions.map((s) => `
            <div class="ai-candidate">
              <div class="ai-candidate-head">
                <strong>${esc(s.name || `User #${s.userId}`)}</strong>
                <span class="ai-small text-muted">${esc(s.jobTitle || '')}${s.projectRole ? ` · project role: ${esc(s.projectRole)}` : ''}</span>
                <span class="badge badge-todo">Available ${num(s.availableHours, ' h')} / ${num(s.capacityHoursPerWeek, ' h')}</span>
              </div>
              <div class="ai-candidate-metrics">
                <span>Utilization ${num(s.utilizationPercent, '%')}</span>
                <span>Open estimated ${num(s.openEstimatedHours, ' h')}</span>
                <span>Open tasks ${num(s.openTasks)}</span>
                <span>Overdue tasks ${num(s.overdueTasks)}</span>
                ${s.score != null ? `<span>Match score ${num(s.score)}</span>` : ''}
              </div>
              ${(s.reasons || []).length ? `<ul class="ai-reason-list">${s.reasons.map((reason) => `<li>${esc(reason)}</li>`).join('')}</ul>` : ''}
            </div>`).join('')}</div>` : '<p class="text-muted ai-small">No eligible candidate was suggested for this task.</p>'}
        </div>`).join('') : '<p class="text-muted">No workload recommendations were produced for this scope and week.</p>'}`;
  }

  function renderRaw(rec) {
    return `<div class="ai-raw-box">
      <p class="ai-small text-muted">This recommendation uses a legacy or unsupported output shape. It is shown for review/history only.</p>
      <pre class="ai-json">${esc(JSON.stringify(rec.result, null, 2))}</pre>
    </div>`;
  }

  function renderInternal(rec, opts) {
    if (!rec.structured) {
      return `<p class="ai-small text-muted">This recommendation predates the structured Phase 10 format. It cannot be applied automatically.</p>${renderRaw(rec)}`;
    }
    if (!rec.result || typeof rec.result !== 'object') return renderRaw(rec);
    if (rec.kind === 'task_generation') return renderTaskPlan(rec, opts);
    if (rec.kind === 'priority') return renderPriority(rec, opts);
    if (rec.kind === 'deadline_risk') return renderRisk(rec, opts);
    if (rec.kind === 'summary') return renderSummary(rec, opts);
    if (rec.kind === 'workload') return renderWorkload(rec, opts);
    return renderRaw(rec);
  }

  function renderHeader(rec) {
    const [label, ico] = kindMeta(rec.kind);
    const requester = rec.requestedBy?.name || 'Unknown';
    return `
      <div class="ai-rec-head">
        <div class="ai-rec-title-row">
          <span class="ai-rec-icon">${icon(ico, 17)}</span>
          <div>
            <h4>${esc(label)} <span class="ai-rec-id">#${esc(rec.id)}</span></h4>
            <p class="ai-small text-muted">${esc(rec.projectId ? `Project #${rec.projectId}` : '')}${rec.taskId ? `${rec.projectId ? ' · ' : ''}Task #${rec.taskId}` : ''}${rec.projectId || rec.taskId ? ' · ' : ''}Requested by ${esc(requester)} on ${esc(fmtDate(rec.createdAt))}</p>
          </div>
        </div>
        <div class="ai-rec-badges">
          ${statusBadge(rec.status)}
          ${sourceBadge(rec.source, !rec.structured)}
        </div>
      </div>`;
  }

  function renderNotice(rec) {
    const parts = [];
    if (rec.notice) parts.push(esc(rec.notice));
    if (rec.contextTruncated) parts.push('Some context was trimmed to fit the configured AI input limit; analysis covers only the supplied subset.');
    if (rec.model) parts.push(`Model: ${esc(rec.model)}${rec.promptVersion ? ` (prompt ${esc(rec.promptVersion)})` : ''}`);
    if (rec.usage) {
      const u = rec.usage;
      parts.push(`Token usage — input ${esc(u.inputTokens ?? '—')}, output ${esc(u.outputTokens ?? '—')}, total ${esc(u.totalTokens ?? '—')}.`);
    }
    if (!parts.length) return '';
    return `<div class="ai-rec-notice">${icon('shield-check', 14)} <div>${parts.map((line) => `<p>${line}</p>`).join('')}</div></div>`;
  }

  function renderLifecycle(rec) {
    if (!rec.reviewedBy && !rec.reviewNote && !rec.reviewedAt) return '';
    return `<div class="ai-lifecycle">
      ${rec.reviewedBy ? `<p><strong>Reviewed by:</strong> ${esc(rec.reviewedBy.name || `User #${rec.reviewedBy.id}`)} · ${esc(fmtDate(rec.reviewedAt))}</p>` : ''}
      ${rec.reviewNote ? `<p><strong>Review note:</strong> ${esc(rec.reviewNote)}</p>` : ''}
    </div>`;
  }

  function renderActions(rec, opts) {
    const canReview = opts.canReview !== false;
    const reviewFn = opts.reviewFn || 'aiReviewSelected';
    const applyFn = opts.applyFn || 'aiApplySelected';
    const noteId = opts.noteId || 'aiReviewNote';
    const applicable = rec.structured && ['task_generation', 'priority'].includes(rec.kind);

    if (rec.status === 'pending') {
      if (!canReview) {
        return '<div class="ai-action-area"><p class="text-muted ai-small">Awaiting review by an authorised reviewer.</p></div>';
      }
      return `<div class="ai-action-area">
        <label class="ai-mini-title" for="${esc(noteId)}">Human review note (optional)</label>
        <textarea id="${esc(noteId)}" class="ai-note" rows="2" maxlength="500" placeholder="Record why you accept or reject this recommendation…"></textarea>
        <div class="ai-action-row">
          <button class="btn btn-sm btn-primary" onclick="${esc(reviewFn)}('accept')">${icon('check-circle', 13)} Accept for possible apply</button>
          <button class="btn btn-sm btn-danger" onclick="${esc(reviewFn)}('reject')">${icon('x', 13)} Reject</button>
        </div>
        <p class="ai-small text-muted">Review is always human. Accepting does not save tasks or changes any data — task plans and priorities require a separate Apply action.</p>
      </div>`;
    }

    if (rec.status === 'accepted') {
      if (!applicable) {
        return `<div class="ai-action-area">
          <p class="ai-advisory-banner">${icon('shield-check', 14)} Accepted for reference. This recommendation is advisory only and cannot be applied automatically.</p>
          ${canReview ? `<button class="btn btn-sm btn-secondary" onclick="${esc(reviewFn)}('reject')">${icon('x', 13)} Reject instead</button>` : ''}
        </div>`;
      }
      return `<div class="ai-action-area">
        <div class="ai-accepted-banner">${icon('check-circle', 14)} Human review accepted. No data has been changed yet.</div>
        ${canReview
          ? `<button class="btn btn-sm btn-primary ai-apply-btn" onclick="${esc(applyFn)}()">${icon('save', 13)} ${rec.kind === 'task_generation' ? 'Apply selected suggestions to project' : 'Apply suggested priority to task'}</button>
             <p class="ai-small text-muted">Applying updates the database in a single transaction and records the action in the audit trail.</p>`
          : '<p class="ai-small text-muted">An authorised reviewer must apply this accepted recommendation.</p>'}
      </div>`;
    }

    if (rec.status === 'applied') {
      return `<div class="ai-action-area"><div class="ai-applied-banner">${icon('check-circle', 14)} Recommendation applied and recorded in the audit trail.</div></div>`;
    }

    if (rec.status === 'rejected') {
      return `<div class="ai-action-area">
        <div class="ai-rejected-banner">${icon('x', 14)} Recommendation rejected. It cannot be applied.</div>
      </div>`;
    }
    return '';
  }

  function renderRecommendation(rec, opts = {}) {
    if (!rec) return '<div class="empty-state"><p>Select a recommendation to review.</p></div>';
    return `<div class="ai-rec-detail" data-rec-id="${esc(rec.id)}">
      ${renderHeader(rec)}
      ${renderNotice(rec)}
      <div class="ai-detail-body">${renderInternal(rec, opts)}</div>
      ${renderLifecycle(rec)}
      ${renderActions(rec, opts)}
    </div>`;
  }

  async function fetchEnvelope(path) {
    const headers = {};
    const token = typeof getToken === 'function' ? getToken() : null;
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch('/api/v1' + path, { headers });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(json?.error?.message || 'Request failed');
      err.code = json?.error?.code || null;
      err.details = json?.error?.details || null;
      throw err;
    }
    return { data: json.data, meta: json.meta || {} };
  }

  function collectRefs(scope) {
    const root = scope ? (typeof scope === 'string' ? document.querySelector(scope) : scope) : document;
    if (!root) return [];
    return Array.from(root.querySelectorAll('.ai-ref-check:checked')).map((input) => input.value);
  }

  function notify(message, type = 'success') {
    let host = document.querySelector('.ai-toast-host');
    if (!host) {
      host = document.createElement('div');
      host.className = 'ai-toast-host';
      document.body.appendChild(host);
    }
    const toast = document.createElement('div');
    toast.className = `ai-toast ai-toast-${type}`;
    toast.textContent = message;
    host.appendChild(toast);
    setTimeout(() => toast.remove(), 5000);
  }

  function errorMessage(error) {
    const message = error?.message || 'Request failed';
    return error?.code ? `${message} (${error.code})` : message;
  }

  return {
    esc,
    fmtDate,
    kindLabel,
    kindMeta,
    statusBadge,
    sourceBadge,
    priorityPill,
    riskBadge,
    renderTaskPlan,
    renderPriority,
    renderRisk,
    renderSummary,
    renderWorkload,
    renderRecommendation,
    renderActions,
    fetchEnvelope,
    collectRefs,
    notify,
    errorMessage,
  };
})();
