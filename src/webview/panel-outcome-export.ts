/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { Session } from '../core/types/session-types';
import {
  extractPromptOutcomes,
  extractEditPatterns,
  extractContextToolingStats,
  renderPromptOutcomesMarkdown,
  renderEditPatternsMarkdown,
  renderContextToolingMarkdown,
} from '../core/outcome-export';

export function writeOutcomeBriefs(sessions: Session[]): void {
  const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!wsRoot) return;

  const outDir = path.join(wsRoot, '.ai-coach');
  try { fs.mkdirSync(outDir, { recursive: true }); } catch { return; }

  const outcomes = extractPromptOutcomes(sessions);
  if (outcomes.length === 0) return;

  const patterns = extractEditPatterns(sessions);
  const contextTooling = extractContextToolingStats(outcomes);

  try {
    fs.writeFileSync(path.join(outDir, 'prompt-outcomes.md'), renderPromptOutcomesMarkdown(outcomes), 'utf8');
    fs.writeFileSync(path.join(outDir, 'code-review-patterns.md'), renderEditPatternsMarkdown(patterns, outcomes), 'utf8');
    fs.writeFileSync(path.join(outDir, 'context-tooling.md'), renderContextToolingMarkdown(contextTooling), 'utf8');
  } catch { /* best-effort */ }
}
