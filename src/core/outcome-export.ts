/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Exports session outcome data to .ai-coach/ for agent-driven feedback loops.
 * Two files are produced:
 *   - prompt-outcomes.md  — prompt text paired with quality signals
 *   - code-review-patterns.md — recurring edit patterns across sessions
 */

import type { Session, SessionRequest } from './types/session-types';

export interface PromptOutcome {
  prompt: string;
  workspace: string;
  harness: string;
  model: string;
  agentMode: string;
  isCanceled: boolean;
  turnsInSession: number;
  turnIndex: number;
  correctionTurns: number;
  aiLoc: number;
  filesEdited: string[];
  toolsUsed: string[];
  elapsedMs: number | null;
  messageLength: number;
  referencedFiles: string[];
}

export interface EditPattern {
  workspace: string;
  language: string;
  filesEdited: string[];
  aiLoc: number;
  sessionCount: number;
}

function countCorrectionTurns(requests: SessionRequest[], index: number): number {
  let corrections = 0;
  for (let i = index + 1; i < requests.length; i++) {
    const text = requests[i].messageText.toLowerCase();
    if (/^(no|wrong|fix|undo|revert|that's not|try again|not what|actually)/i.test(text)) {
      corrections++;
    } else {
      break;
    }
  }
  return corrections;
}

export function extractPromptOutcomes(sessions: Session[]): PromptOutcome[] {
  const outcomes: PromptOutcome[] = [];
  for (const s of sessions) {
    for (let i = 0; i < s.requests.length; i++) {
      const r = s.requests[i];
      if (r.messageText.trim().length < 10) continue;
      outcomes.push({
        prompt: r.messageText.slice(0, 500),
        workspace: s.workspaceName,
        harness: s.harness,
        model: r.modelId,
        agentMode: r.agentMode,
        isCanceled: r.isCanceled,
        turnsInSession: s.requests.length,
        turnIndex: i,
        correctionTurns: countCorrectionTurns(s.requests, i),
        aiLoc: r.aiCode.reduce((sum, c) => sum + c.loc, 0),
        filesEdited: r.editedFiles.slice(0, 10),
        toolsUsed: r.toolsUsed.slice(0, 10),
        elapsedMs: r.totalElapsed,
        messageLength: r.messageLength,
        referencedFiles: r.referencedFiles.slice(0, 5),
      });
    }
  }
  return outcomes;
}

export function extractEditPatterns(sessions: Session[]): EditPattern[] {
  const langMap = new Map<string, { workspaces: Set<string>; files: Set<string>; loc: number; sessionCount: number }>();
  for (const s of sessions) {
    const sessionLangs = new Set<string>();
    for (const r of s.requests) {
      for (const block of r.aiCode) {
        if (!block.language || block.language === 'unknown') continue;
        let entry = langMap.get(block.language);
        if (!entry) {
          entry = { workspaces: new Set(), files: new Set(), loc: 0, sessionCount: 0 };
          langMap.set(block.language, entry);
        }
        entry.workspaces.add(s.workspaceName);
        entry.loc += block.loc;
        for (const f of r.editedFiles) entry.files.add(f);
        sessionLangs.add(block.language);
      }
    }
    for (const lang of sessionLangs) {
      const entry = langMap.get(lang);
      if (entry) entry.sessionCount++;
    }
  }

  return Array.from(langMap.entries())
    .sort((a, b) => b[1].loc - a[1].loc)
    .slice(0, 20)
    .map(([language, data]) => ({
      workspace: Array.from(data.workspaces).join(', '),
      language,
      filesEdited: Array.from(data.files).slice(0, 20),
      aiLoc: data.loc,
      sessionCount: data.sessionCount,
    }));
}

export function renderPromptOutcomesMarkdown(outcomes: PromptOutcome[]): string {
  const good = outcomes.filter(o => !o.isCanceled && o.correctionTurns === 0 && o.aiLoc > 0);
  const bad = outcomes.filter(o => o.isCanceled || o.correctionTurns >= 2);
  const mid = outcomes.filter(o => !o.isCanceled && o.correctionTurns === 1);

  const renderSection = (label: string, items: PromptOutcome[]) => {
    if (items.length === 0) return '';
    const sampled = items.slice(0, 30);
    return [
      `## ${label} (${items.length} total)`,
      '',
      ...sampled.map(o => [
        `### ${o.workspace} — ${o.harness}`,
        '',
        `> ${o.prompt.replaceAll('\n', ' ').slice(0, 200)}`,
        '',
        `- Model: ${o.model || 'unknown'} | Mode: ${o.agentMode || 'unknown'}`,
        `- Canceled: ${o.isCanceled} | Correction turns: ${o.correctionTurns}`,
        `- AI LOC: ${o.aiLoc} | Files edited: ${o.filesEdited.length} | Tools: ${o.toolsUsed.join(', ') || 'none'}`,
        `- Referenced files: ${o.referencedFiles.join(', ') || 'none'}`,
        `- Message length: ${o.messageLength} chars | Elapsed: ${o.elapsedMs ? `${Math.round(o.elapsedMs / 1000)}s` : 'unknown'}`,
        '',
      ].join('\n')),
    ].join('\n');
  };

  return [
    '# Prompt Quality Outcomes',
    '',
    `> Generated ${new Date().toISOString()} by AI Engineer Coach`,
    `> Total prompts analyzed: ${outcomes.length}`,
    '',
    '---',
    '',
    renderSection('Effective Prompts (no corrections, produced code)', good),
    renderSection('Needs Improvement (1 correction turn)', mid),
    renderSection('Struggling Prompts (canceled or 2+ corrections)', bad),
    '',
    '---',
    '',
    '## Task for Agent',
    '',
    '1. Compare effective vs struggling prompts. What patterns make prompts succeed?',
    '2. Identify the top 3 actionable improvements for this developer\'s prompting style.',
    '3. If patterns are workspace-specific, note which workspace needs different guidance.',
    '4. Write recommendations to `.ai-coach/prompt-recommendations.md`.',
  ].join('\n');
}

export function renderEditPatternsMarkdown(patterns: EditPattern[], outcomes: PromptOutcome[]): string {
  const cancelRate = outcomes.length > 0
    ? (outcomes.filter(o => o.isCanceled).length / outcomes.length * 100).toFixed(1)
    : '0';
  const avgCorrections = outcomes.length > 0
    ? (outcomes.reduce((s, o) => s + o.correctionTurns, 0) / outcomes.length).toFixed(2)
    : '0';

  return [
    '# Code Review Patterns',
    '',
    `> Generated ${new Date().toISOString()} by AI Engineer Coach`,
    `> Sessions analyzed: ${new Set(outcomes.map(o => o.workspace)).size} workspaces`,
    `> Overall cancel rate: ${cancelRate}% | Avg correction turns: ${avgCorrections}`,
    '',
    '---',
    '',
    '## Edit Patterns by Language',
    '',
    ...patterns.map(p => [
      `### ${p.language}`,
      '',
      `- AI LOC: ${p.aiLoc} across ${p.sessionCount} sessions`,
      `- Workspaces: ${p.workspace}`,
      `- Sample files: ${p.filesEdited.slice(0, 5).join(', ')}`,
      '',
    ].join('\n')),
    '---',
    '',
    '## Recurring Edit Hotspots',
    '',
    (() => {
      const fileCounts = new Map<string, number>();
      for (const o of outcomes) {
        for (const f of o.filesEdited) {
          fileCounts.set(f, (fileCounts.get(f) || 0) + 1);
        }
      }
      return Array.from(fileCounts.entries())
        .filter(([, c]) => c >= 3)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 15)
        .map(([file, count]) => `- **${file}** — edited in ${count} prompts`)
        .join('\n') || '(No files edited 3+ times)';
    })(),
    '',
    '---',
    '',
    '## Task for Agent',
    '',
    '1. Identify recurring code review patterns — what types of edits keep happening?',
    '2. Flag files that are edited frequently — do they need better test coverage or clearer specs?',
    '3. Suggest CLAUDE.md or project instruction updates to prevent recurring issues.',
    '4. Write recommendations to `.ai-coach/code-review-recommendations.md`.',
  ].join('\n');
}
