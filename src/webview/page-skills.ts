/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/* Skills page -- heuristic triage for skill opportunities */

import { DateFilter, WorkflowCluster, WorkflowOptimizationData, SkillTriageResult, TriagedCluster, CatalogItem } from '../core/types';
import { rpc, COLORS } from './shared';
import { html, render } from './render';
import { consumeNavHint, updateNavBadge } from './app';
import { getSkillCache, setSkillCache } from './skill-cache';

/** Set of cluster IDs the user has dismissed in this session */
const dismissed = new Set<string>();

/** Cached results so dismiss can re-render without re-fetching */
let lastTriaged: TriagedCluster[] = [];
let lastClusters: WorkflowCluster[] = [];
let lastResultsEl: HTMLElement | null = null;

/** Current page-level filter for cache scoping */
let activeFilter: DateFilter = {};

export async function renderSkills(container: HTMLElement, currentFilter: DateFilter): Promise<void> {
  activeFilter = currentFilter;
  // Fetch workspaces to populate the selector
  const workspaces = await rpc<{ id: string; name: string }[]>('getWorkspaces');

  // Default workspace: current sidebar filter if set
  const filterWsId = currentFilter.workspaceId
    ? (workspaces.find(w => w.id === currentFilter.workspaceId)?.id || '')
    : '';

  render(html`
    <div class="sk-header">
      <h1>Skill Finder</h1>
      <p class="sk-subtitle">Analyze your repeated prompts to discover custom skill opportunities and matching community skills.</p>
    </div>

    <div class="sk-toolbar">
      <div class="sk-toolbar-row">
        <label class="sk-lookback">
          <span>Workspace</span>
          <select id="skWorkspaceSelect" class="sk-select">
            <option value="">All workspaces</option>
            ${workspaces.map(ws => html`<option value="${ws.id}" selected="${ws.id === filterWsId || undefined}">${ws.name}</option>`)}
          </select>
        </label>
      </div>
      <div class="sk-toolbar-row">
        <label class="sk-lookback">
          <span>Look back</span>
          <select id="lookbackSelect" class="sk-select">
            <option value="1">1 month</option>
            <option value="3">3 months</option>
            <option value="6" selected>6 months</option>
            <option value="12">12 months</option>
            <option value="0">All time</option>
          </select>
        </label>
      </div>
      <div class="sk-toolbar-row">
        <button id="analyzeBtn" class="sk-btn sk-btn-primary">Analyze</button>
        <span id="analyzeStatus" class="sk-status"></span>
      </div>
    </div>

    <section class="sk-section" id="customSection">
      <h2 class="sk-section-title">Custom Skill Opportunities</h2>
      <div id="customResults">
        <p class="sk-empty">Select a workspace and click Analyze to find repeated patterns that could become skills.</p>
      </div>
    </section>

  `, container);

  document.getElementById('analyzeBtn')!.addEventListener('click', triggerRunAnalysis);

  // Check for cached results from dashboard scan
  const cached = getSkillCache(currentFilter);
  if (cached && cached.clusters.length > 0) {
    renderCachedResults(cached.clusters, cached.triaged, cached.catalogMatches);
    return;
  }

  // Auto-run if navigated from dashboard with hint (no cache available)
  const hint = consumeNavHint();
  if (hint === 'auto-run') {
    setTimeout(triggerRunAnalysis, 100);
  }
}

/* ── Render cached results from dashboard ─────────────────────────── */

function renderCachedResults(clusters: WorkflowCluster[], triaged: TriagedCluster[], _catalogMatches: CatalogItem[]): void {
  const statusEl = document.getElementById('analyzeStatus')!;
  const customEl = document.getElementById('customResults')!;

  const strong = triaged.filter(t => t.verdict === 'strong').slice(0, 10);
  lastTriaged = strong;
  lastClusters = clusters;
  lastResultsEl = customEl;

  if (strong.length === 0) {
    statusEl.textContent = `Found ${clusters.length} patterns — no strong skill opportunities.`;
    render(html`<p class="sk-empty">No repeating agent tasks detected.</p>`, customEl);
  } else {
    statusEl.textContent = `${strong.length} skill ${strong.length === 1 ? 'opportunity' : 'opportunities'} found (from dashboard scan)`;
    renderTriageResults(customEl, strong, clusters);
  }

  updateNavBadge('badge-skills', strong.length);
}

/* ── Analysis Flow ────────────────────────────────────────────────── */

async function runAnalysis(): Promise<void> {
  const btn = document.getElementById('analyzeBtn') as HTMLButtonElement;
  const statusEl = document.getElementById('analyzeStatus')!;
  const customEl = document.getElementById('customResults')!;

  const workspaceId = (document.getElementById('skWorkspaceSelect') as HTMLSelectElement).value;
  const workspaceName = workspaceId
    ? ((document.getElementById('skWorkspaceSelect') as HTMLSelectElement).selectedOptions[0]?.textContent || workspaceId)
    : undefined;
  const lookback = Number.parseInt((document.getElementById('lookbackSelect') as HTMLSelectElement).value, 10);

  btn.disabled = true;
  btn.textContent = 'Analyzing...';
  statusEl.textContent = '';
  render(html`<p class="sk-loading">Scanning for repeated prompts...</p>`, customEl);
  dismissed.clear();

  // Build filter
  const filter: Record<string, unknown> = {};
  if (lookback > 0) {
    const d = new Date();
    d.setMonth(d.getMonth() - lookback);
    filter.fromDate = d.toISOString().slice(0, 10);
  }
  if (workspaceId) filter.workspaceId = workspaceId;

  let clusters: WorkflowCluster[] = [];

  try {
    const data = await rpc<WorkflowOptimizationData>('getWorkflowOptimization', filter);
    clusters = data.clusters || [];

    if (clusters.length === 0) {
      render(html`<p class="sk-empty">No repeated patterns found. Try extending the lookback period or selecting a different workspace.</p>`, customEl);
      return;
    }

    // Send top 20 most repeated clusters with full examples to AI
    const top20 = clusters.slice(0, 20);
    statusEl.textContent = `Found ${clusters.length} patterns \u2014 sending top ${top20.length} to AI triage...`;

    const result = await rpc<SkillTriageResult>('triageSkills', {
      clusters: top20.map(c => ({
        id: c.id, label: c.label, occurrences: c.occurrences,
        sessions: c.sessions, cancelRate: c.cancelRate,
        avgCorrectionTurns: c.avgCorrectionTurns,
        workspaces: c.workspaces,
        examples: c.examples.slice(0, 5),
      })),
      workspace: workspaceName,
    } as Record<string, unknown>);

    const strong = (result.triaged || []).filter(t => t.verdict === 'strong').slice(0, 10);
    lastTriaged = strong;
    lastClusters = clusters;
    lastResultsEl = customEl;

    if (strong.length === 0) {
      statusEl.textContent = 'No strong skill opportunities found.';
      render(html`<p class="sk-empty">No repeating agent tasks detected. Your prompts may already be well-served or too diverse.</p>`, customEl);
    } else {
      statusEl.textContent = `${strong.length} skill ${strong.length === 1 ? 'opportunity' : 'opportunities'} found`;
      renderTriageResults(customEl, strong, clusters);
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Analysis failed';
    render(html`<p class="sk-error">Error: ${msg}</p>`, customEl);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Analyze';
  }

  setSkillCache({ clusters, triaged: lastTriaged, catalogMatches: [], timestamp: Date.now() }, activeFilter);
  updateNavBadge('badge-skills', lastTriaged.length);
}

function triggerRunAnalysis(): void {
  void runAnalysis();
}

/* ── Triage Results (Custom Skills) ───────────────────────────────── */

function renderTriageResults(container: HTMLElement, triaged: TriagedCluster[], clusters: WorkflowCluster[]): void {
  const visible = triaged.filter(t => !dismissed.has(t.id));
  if (visible.length === 0) {
    render(html`<p class="sk-empty">All suggestions dismissed. Run analysis again to refresh.</p>`, container);
    return;
  }
  render(html`<div class="sk-grid">${visible.map((t, i) => {
    const cluster = clusters.find(c => c.id === t.id);
    return html`
      <div class="sk-card" data-idx="${i}" data-id="${t.id}">
        <div class="sk-card-header">
          <span class="sk-rank">${i + 1}</span>
          <div class="sk-card-title">${t.suggestedSkillName || t.label}</div>
          <button class="sk-btn-dismiss" data-dismiss-id="${t.id}" title="Dismiss">\u00d7</button>
        </div>
        <div class="sk-card-body">
          <p class="sk-card-reason">${t.reason}</p>
          ${cluster ? html`
            <div class="sk-card-meta">
              <span>${cluster.occurrences} repetitions</span>
              <span>${cluster.sessions} sessions</span>
              ${cluster.cancelRate > 0 ? html`<span>${cluster.cancelRate}% cancelled</span>` : null}
            </div>
            ${cluster.examples.length > 0 ? html`<div class="sk-card-examples">${cluster.examples.slice(0, 3).map(ex => html`<div class="sk-card-example">${ex.length > 120 ? ex.slice(0, 117) + '...' : ex}</div>`)}</div>` : null}
            <div class="sk-card-actions">
              <button class="sk-btn sk-btn-install" data-cluster-idx="${i}">Create Skill</button>
              <div class="sk-card-preview" data-cluster-idx="${i}"></div>
            </div>` : null}
        </div>
      </div>`;
  })}</div>`, container);

  // Install buttons
  for (const btn of container.querySelectorAll('.sk-btn-install')) {
    btn.addEventListener('click', (e) => {
      void (async () => {
        const el = e.currentTarget as HTMLButtonElement;
        const idx = Number.parseInt(el.dataset.clusterIdx || '0', 10);
        const t = visible[idx];
        if (!t) return;
        const cluster = clusters.find(c => c.id === t.id);
        if (!cluster) return;

        el.disabled = true;
        el.textContent = 'Creating...';

        try {
          const res = await rpc<{ briefPath: string; slug: string }>('generateSkillContent', {
            label: t.suggestedSkillName || t.label,
            pattern: cluster.label,
            occurrences: cluster.occurrences,
            sessions: cluster.sessions,
            examples: cluster.examples.slice(0, 5),
            skillDraft: cluster.skillDraft,
          } as Record<string, unknown>);

          const previewEl = el.parentElement?.querySelector<HTMLElement>('.sk-card-preview');
          if (previewEl) {
            render(html`<span class="sk-installed-msg">Skill brief saved to ${res.briefPath} — agent opened in terminal.</span>`, previewEl);
          }

          el.textContent = 'Sent to Agent';
          el.classList.add('sk-btn-done');
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : 'Failed to create skill brief';
          el.textContent = 'Create Skill';
          el.disabled = false;
          const previewEl = el.parentElement?.querySelector<HTMLElement>('.sk-card-preview');
          if (previewEl) render(html`<span class="sk-error">${msg}</span>`, previewEl);
        }
      })();
    });
  }

  // Dismiss buttons
  for (const btn of container.querySelectorAll('.sk-btn-dismiss')) {
    btn.addEventListener('click', (e) => {
      const id = (e.currentTarget as HTMLElement).dataset.dismissId || '';
      if (!id) return;
      dismissed.add(id);
      if (lastResultsEl) renderTriageResults(lastResultsEl, lastTriaged, lastClusters);
    });
  }
}

