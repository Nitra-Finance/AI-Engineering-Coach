/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { fileUriToPath } from '../core/helpers';
import { Analyzer } from '../core/analyzer';
import { ParseResult } from '../core/parser';
import { readFileSafe } from '../core/parser-shared';
import { Workspace } from '../core/types';
import { exportSummaryFiles } from '../summary-export-vscode';
import { getCatalogItems } from './panel-catalog';
import { readTextWithByteLimit } from './fetch-utils';
import { validateDateFilter } from './panel-rpc';
import { isNumber, isOptionalString, isRecord, isString, postError, postEvent, postResponse, RequestMessage, safeJoinUnder } from './panel-shared';

function writeAgentBrief(subDir: string, filename: string, content: string): string | undefined {
  const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!wsRoot) return undefined;
  const outDir = path.join(wsRoot, '.ai-coach', subDir);
  fs.mkdirSync(outDir, { recursive: true });
  const filePath = path.join(outDir, filename);
  fs.writeFileSync(filePath, content, 'utf8');
  return filePath;
}

type CustomPanelMethodName =
  | 'createSkill'
  | 'generateSkillContent'
  | 'generateLearningQuiz'
  | 'generateLearningResources'
  | 'generateCodeComparison'
  | 'generateDidYouKnow'
  | 'exportSummary'
  | 'installSkill'
  | 'installCatalogItem'
  | 'triageSkills'
  | 'discoverCatalog'
  | 'triageCatalog'
  | 'reviewContextFiles'
  | 'getWorkspaceDeps'
  | 'getSdlcToolAnalysis'
  | 'getSdlcRepoScan'
  | 'getSdlcGitHubData';

type RequestHandler = (msg: RequestMessage) => void | Promise<void>;
type QuizDifficulty = 'easy' | 'medium' | 'hard';
type QuizRequestContext = {
  languages: string[];
  topics: string[];
  difficulty: QuizDifficulty;
  solved: number;
  failed: number;
  solvedSamples: string[];
  failedSamples: string[];
  focusSkills: string[];
  packageDeps: string[];
  customGoals: string[];
  leitnerBox: number;
  reviewTopics: string[];
};
type QuizQuestion = {
  question: string;
  choices: string[];
  correctIndex: number;
  explanation: string;
  difficulty: string;
  topic: string;
};

const QUIZ_DIFFICULTIES: ReadonlySet<QuizDifficulty> = new Set(['easy', 'medium', 'hard']);

const CATALOG_MAX_BYTES = 1024 * 1024;

async function readCappedText(response: Response): Promise<string> {
  return readTextWithByteLimit(response, CATALOG_MAX_BYTES, 'Catalog item too large');
}

function getStringArray(value: unknown, limit: number): string[] {
  return Array.isArray(value) ? value.filter(isString).slice(0, limit) : [];
}

function toText(value: unknown): string {
  if (isString(value)) return value;
  if (isNumber(value) || typeof value === 'boolean') return String(value);
  return '';
}

function getObjectKeys(value: unknown): string[] {
  return isRecord(value) ? Object.keys(value) : [];
}

function readJsonRecord(filePath: string): Record<string, unknown> | undefined {
  const content = readFileSafe(filePath);
  if (!content) return undefined;
  const parsed: unknown = JSON.parse(content);
  return isRecord(parsed) ? parsed : undefined;
}

export class PanelRequestService {
  private matchesWorkspace(session: { workspaceId: string; workspaceName: string }, workspaceId?: string): boolean {
    if (!workspaceId) return true;
    return session.workspaceId === workspaceId || session.workspaceName === workspaceId;
  }

  private readonly handlers: Record<CustomPanelMethodName, RequestHandler> = {
    createSkill: this.handleCreateSkill.bind(this),
    generateSkillContent: this.handleGenerateSkillContent.bind(this),
    generateLearningQuiz: this.handleGenerateLearningQuiz.bind(this),
    generateLearningResources: this.handleGenerateLearningResources.bind(this),
    generateCodeComparison: this.handleGenerateCodeComparison.bind(this),
    generateDidYouKnow: this.handleGenerateDidYouKnow.bind(this),
    exportSummary: this.handleExportSummary.bind(this),
    installSkill: this.handleInstallSkill.bind(this),
    installCatalogItem: this.handleInstallCatalogItem.bind(this),
    triageSkills: this.handleTriageSkills.bind(this),
    discoverCatalog: this.handleDiscoverCatalog.bind(this),
    triageCatalog: this.handleTriageCatalog.bind(this),
    reviewContextFiles: this.handleReviewContextFiles.bind(this),
    getWorkspaceDeps: this.handleGetWorkspaceDeps.bind(this),
    getSdlcToolAnalysis: this.handleGetSdlcToolAnalysis.bind(this),
    getSdlcRepoScan: this.handleGetSdlcRepoScan.bind(this),
    getSdlcGitHubData: this.handleGetSdlcGitHubData.bind(this),
  };

  constructor(
    private readonly webview: vscode.Webview,
    private readonly getAnalyzer: () => Analyzer | undefined,
    private readonly getParseResult: () => ParseResult | undefined,
  ) {}

  tryHandle(msg: RequestMessage): boolean {
    if (!Object.prototype.hasOwnProperty.call(this.handlers, msg.method)) return false;
    const handler = this.handlers[msg.method as CustomPanelMethodName];
    if (typeof handler !== 'function') return false;
    void Promise.resolve(handler(msg)).catch((error: unknown) => {
      postError(this.webview, msg.id, error instanceof Error ? error.message : 'Internal error');
    });
    return true;
  }

  private get analyzer(): Analyzer | undefined {
    return this.getAnalyzer();
  }

  private get parseResult(): ParseResult | undefined {
    return this.getParseResult();
  }

  private getQuizRequestContext(msg: RequestMessage): QuizRequestContext {
    const params = (msg.params ?? {}) as Record<string, unknown>;
    const difficultyValue = isString(params.difficulty) && QUIZ_DIFFICULTIES.has(params.difficulty as QuizDifficulty)
      ? params.difficulty as QuizDifficulty
      : 'easy';

    return {
      languages: getStringArray(params.languages, 10),
      topics: getStringArray(params.topics, 10),
      difficulty: difficultyValue,
      solved: isNumber(params.solved) ? params.solved : 0,
      failed: isNumber(params.failed) ? params.failed : 0,
      solvedSamples: getStringArray(params.solvedSamples, 5),
      failedSamples: getStringArray(params.failedSamples, 5),
      focusSkills: getStringArray(params.focusSkills, 10),
      packageDeps: getStringArray(params.packageDeps, 30),
      customGoals: getStringArray(params.customGoals, 5),
      leitnerBox: isNumber(params.leitnerBox) ? params.leitnerBox : 0,
      reviewTopics: getStringArray(params.reviewTopics, 10),
    };
  }

  private buildQuizSystemPrompt(context: QuizRequestContext): string {
    const reviewContext = context.leitnerBox > 0
      ? `\nSPACED REPETITION (Leitner Box ${context.leitnerBox}/7):
- Box 1-2: New/recently failed topics — ask fundamental questions to build base understanding
- Box 3-4: Intermediate retention — ask application questions that require combining concepts
- Box 5-6: Good retention — ask advanced/tricky edge-case questions
- Box 7: Mastered — ask interview-level questions to validate deep understanding
Current box topics to review: ${context.reviewTopics.join(', ') || 'general'}`
      : '';

    const depsContext = context.packageDeps.length > 0
      ? `\nECOSYSTEM CONTEXT (dependencies from their project — use as context for realistic coding scenarios):
${context.packageDeps.join(', ')}
Use these to create realistic code snippets and scenarios. DO NOT ask what a package does or how to install it. Instead, write code USING these tools and ask about behavior, output, or bugs.`
      : '';

    const goalsContext = context.customGoals.length > 0
      ? `\nUSER'S CUSTOM LEARNING GOALS (prioritize these):
${context.customGoals.map(goal => `- ${goal}`).join('\n')}`
      : '';

    const focusContext = context.focusSkills.length > 0
      ? `\nSKILL POINTS INVESTED (these are the topics the dev WANTS to learn — weight questions toward these):
${context.focusSkills.map(skill => `- ${skill}`).join('\n')}`
      : '';

    const solvedContext = context.solvedSamples.length > 0
      ? `Questions they already know (avoid similar ones):\n${context.solvedSamples.map(sample => `- ${sample}`).join('\n')}`
      : '';
    const failedContext = context.failedSamples.length > 0
      ? `Questions they struggled with (create related ones to reinforce):\n${context.failedSamples.map(sample => `- ${sample}`).join('\n')}`
      : '';

    return `You are a senior developer creating realistic coding challenges that test practical knowledge within a specific tech ecosystem.

Generate exactly 3 multiple-choice questions. Each question must have exactly 4 choices with exactly one correct answer.

CRITICAL RULES — READ CAREFULLY:
- Questions must present REALISTIC CODING SCENARIOS — "What happens when you run this code?", "Which approach correctly handles X?", "What is the output of this snippet?"
- Include SHORT CODE SNIPPETS (2-6 lines) in the question whenever possible. Use the actual language syntax.
- DO NOT ask "What is the main benefit of installing @types/X" or "What does package Y do" — these are trivia, not coding challenges
- DO NOT ask about installing, configuring, or comparing packages. Ask about WRITING CODE with them.
- Good question types: debug this code, predict the output, fix the bug, choose the correct implementation, identify the error
- The developer's dependencies are context for WHAT ecosystem to quiz on, not individual packages to ask about
- Difficulty level: ${context.difficulty}
  - easy: common patterns, typical gotchas, "what does this code print?" — practical fundamentals
  - medium: subtle bugs, async edge cases, performance pitfalls, type system challenges — requires deeper understanding
  - hard: architecture trade-offs, concurrency bugs, security vulnerabilities in code — expert-level reasoning
- Explanations should teach a practical insight the developer can USE in their code, in 1-2 sentences
- The "topic" field should match one of the focus skills listed below (e.g. "Error Handling", "Async", "Type System")
${reviewContext}${depsContext}${goalsContext}${focusContext}
${solvedContext}
${failedContext}

Respond with a JSON object: {"items":[{"question":"...","choices":["A","B","C","D"],"correctIndex":0,"explanation":"...","difficulty":"easy|medium|hard","topic":"..."}]}`;
  }

  private buildQuizUserPrompt(context: QuizRequestContext): string {
    return `Developer profile:
- Languages: ${context.languages.join(', ') || 'general programming'}
- Topics of interest: ${context.topics.join(', ') || 'general software engineering'}
- Stats: ${context.solved} solved, ${context.failed} failed
- Current difficulty: ${context.difficulty}
${context.packageDeps.length > 0 ? `- Key dependencies: ${context.packageDeps.slice(0, 15).join(', ')}` : ''}
${context.focusSkills.length > 0 ? `- Skill focus areas: ${context.focusSkills.join(', ')}` : ''}

Generate 3 ${context.difficulty} interview-style questions tailored to this developer's actual stack.`;
  }

  private async handleExportSummary(msg: RequestMessage): Promise<void> {
    if (!this.analyzer) {
      postError(this.webview, msg.id, 'Dashboard data is still loading. Try again once the dashboard is ready.');
      return;
    }

    const params = (msg.params ?? {}) as Record<string, unknown>;
    const filter = isRecord(params.filter) ? validateDateFilter(params.filter) : validateDateFilter(params);

    try {
      const result = await exportSummaryFiles(this.analyzer, filter);
      postResponse(this.webview, msg.id, result);
    } catch (error: unknown) {
      postError(this.webview, msg.id, error instanceof Error ? error.message : 'Failed to export summary');
    }
  }

  private normalizeQuizQuestions(response: { items: QuizQuestion[] } | QuizQuestion[], fallbackDifficulty: QuizDifficulty): Array<{
    question: string;
    choices: string[];
    correctIndex: number;
    explanation: string;
    difficulty: QuizDifficulty;
    topic: string;
  }> {
    const questions = Array.isArray(response) ? response : response.items ?? [];
    return questions
      .filter(question =>
        typeof question.question === 'string' &&
        Array.isArray(question.choices) && question.choices.length === 4 &&
        typeof question.correctIndex === 'number' && question.correctIndex >= 0 && question.correctIndex < 4 &&
        typeof question.explanation === 'string',
      )
      .slice(0, 3)
      .map(question => ({
        question: question.question,
        choices: question.choices.map(choice => toText(choice)),
        correctIndex: question.correctIndex,
        explanation: question.explanation,
        difficulty: QUIZ_DIFFICULTIES.has(question.difficulty as QuizDifficulty) ? question.difficulty as QuizDifficulty : fallbackDifficulty,
        topic: toText(question.topic) || 'general',
      }));
  }

  private readWorkspaceDependencyLists(pkgPath: string): { dependencies: string[]; devDependencies: string[] } | undefined {
    const pkg = readJsonRecord(pkgPath);
    if (!pkg) return undefined;
    return {
      dependencies: getObjectKeys(pkg.dependencies),
      devDependencies: getObjectKeys(pkg.devDependencies),
    };
  }

  private handleCreateSkill(msg: RequestMessage): void {
    const params = (msg.params ?? {}) as Record<string, unknown>;
    const prompt = isString(params.prompt) ? params.prompt : '';
    if (!prompt) return;

    void vscode.commands.executeCommand('workbench.action.chat.open', {
      query: prompt,
    }).then(
      () => postResponse(this.webview, msg.id, { ok: true }),
      () => postError(this.webview, msg.id, 'Failed to open Copilot Chat'),
    );
  }

  private async handleGenerateSkillContent(msg: RequestMessage): Promise<void> {
    const params = (msg.params ?? {}) as Record<string, unknown>;
    const label = isString(params.label) ? params.label : 'skill';
    const pattern = isString(params.pattern) ? params.pattern : '';
    const occurrences = isNumber(params.occurrences) ? params.occurrences : 0;
    const sessions = isNumber(params.sessions) ? params.sessions : 0;
    const examples = Array.isArray(params.examples) ? (params.examples as string[]).slice(0, 5) : [];
    const skillDraft = isString(params.skillDraft) ? params.skillDraft : '';

    const slug = label.toLowerCase().replaceAll(/[^a-z0-9]+/g, '-').replaceAll(/-+/g, '-').replaceAll(/^-|-$/g, '');

    const brief = [
      `# Skill Brief: ${label}`,
      '',
      '> This file was generated by AI Engineer Coach. Use your code agent to create a production-ready skill from this context.',
      '',
      '## Pattern',
      '',
      `- **Name**: ${label}`,
      `- **Canonical pattern**: ${pattern}`,
      `- **Occurrences**: ${occurrences} times across ${sessions} sessions`,
      '',
      '## Example prompts',
      '',
      ...examples.map(ex => `- "${ex}"`),
      '',
      '## Draft',
      '',
      skillDraft,
      '',
    ].join('\n');

    const briefPath = writeAgentBrief('skill-briefs', `${slug}.md`, brief);
    if (!briefPath) { postError(this.webview, msg.id, 'No workspace folder open'); return; }
    postResponse(this.webview, msg.id, { briefPath, slug });
  }

  private handleGenerateLearningQuiz(msg: RequestMessage): void {
    const context = this.getQuizRequestContext(msg);
    const systemPrompt = this.buildQuizSystemPrompt(context);
    const userPrompt = this.buildQuizUserPrompt(context);

    const brief = `# Learning Quiz Brief\n\n## System\n\n${systemPrompt}\n\n## Prompt\n\n${userPrompt}`;
    const briefPath = writeAgentBrief('learning', 'quiz-brief.md', brief);
    if (!briefPath) { postError(this.webview, msg.id, 'No workspace folder open'); return; }
    postResponse(this.webview, msg.id, { agentBrief: briefPath });
  }

  private handleGenerateCodeComparison(msg: RequestMessage): void {
    const params = (msg.params ?? {}) as Record<string, unknown>;
    const languages = Array.isArray(params.languages) ? (params.languages as string[]).slice(0, 10) : [];
    const difficulty = isString(params.difficulty) ? params.difficulty : 'medium';

    const brief = [
      '# Code Comparison Brief',
      '',
      `Languages: ${languages.join(', ') || 'general'}`,
      `Difficulty: ${difficulty}`,
      '',
      'Generate 3 code comparison rounds. Each round has two short snippets (4-12 lines) doing the same task — one subtly better.',
      'Write the result as JSON to the -result.json sibling file.',
    ].join('\n');
    const briefPath = writeAgentBrief('learning', 'code-comparison-brief.md', brief);
    if (!briefPath) { postError(this.webview, msg.id, 'No workspace folder open'); return; }
    postResponse(this.webview, msg.id, { agentBrief: briefPath });
  }

  private handleGenerateDidYouKnow(msg: RequestMessage): void {
    const params = (msg.params ?? {}) as Record<string, unknown>;
    const languages = Array.isArray(params.languages) ? (params.languages as string[]).slice(0, 10) : [];
    const packageDeps = Array.isArray(params.packageDeps) ? (params.packageDeps as string[]).slice(0, 30) : [];
    const workspaces = Array.isArray(params.workspaces) ? (params.workspaces as string[]).slice(0, 10) : [];

    const brief = [
      '# Did You Know Brief',
      '',
      `Languages: ${languages.join(', ') || 'general'}`,
      `Dependencies: ${packageDeps.join(', ') || 'none'}`,
      `Projects: ${workspaces.join(', ') || 'none'}`,
      '',
      'Generate 5 practical "Did you know?" facts tailored to this stack. Each must be actionable and specific.',
    ].join('\n');
    const briefPath = writeAgentBrief('learning', 'did-you-know-brief.md', brief);
    if (!briefPath) { postError(this.webview, msg.id, 'No workspace folder open'); return; }
    postResponse(this.webview, msg.id, { agentBrief: briefPath });
  }

  private handleGenerateLearningResources(msg: RequestMessage): void {
    const params = (msg.params ?? {}) as Record<string, unknown>;
    const languages = Array.isArray(params.languages) ? (params.languages as string[]).slice(0, 10) : [];
    const gaps = Array.isArray(params.gaps) ? (params.gaps as string[]).slice(0, 10) : [];
    const packageDeps = Array.isArray(params.packageDeps) ? (params.packageDeps as string[]).slice(0, 20) : [];

    const brief = [
      '# Learning Resources Brief',
      '',
      `Languages: ${languages.join(', ') || 'general'}`,
      `Dependencies: ${packageDeps.join(', ') || 'none'}`,
      `Knowledge gaps: ${gaps.join(', ') || 'none'}`,
      '',
      'Recommend 6 real, verified learning resources (docs, repos, tutorials) for this stack.',
    ].join('\n');
    const briefPath = writeAgentBrief('learning', 'resources-brief.md', brief);
    if (!briefPath) { postError(this.webview, msg.id, 'No workspace folder open'); return; }
    postResponse(this.webview, msg.id, { agentBrief: briefPath });
  }

  private handleGetWorkspaceDeps(msg: RequestMessage): void {
    if (!this.parseResult) {
      postResponse(this.webview, msg.id, { deps: [] });
      return;
    }

    const params = (msg.params ?? {}) as Record<string, unknown>;
    const limit = isNumber(params.limit) ? Math.min(params.limit, 20) : 10;
    const wsActivity = new Map<string, number>();
    for (const session of this.parseResult.sessions) {
      const existing = wsActivity.get(session.workspaceId) || 0;
      const ts = session.lastMessageDate || session.creationDate || 0;
      if (ts > existing) wsActivity.set(session.workspaceId, ts);
    }

    const deps: { workspace: string; dependencies: string[]; devDependencies: string[] }[] = [];
    for (const workspace of this.resolveWorkspaceRoots().sort((a, b) => (wsActivity.get(b.workspaceId) || 0) - (wsActivity.get(a.workspaceId) || 0)).slice(0, limit)) {
      const pkgPath = path.join(workspace.rootPath, 'package.json');
      try {
        const packageLists = this.readWorkspaceDependencyLists(pkgPath);
        if (!packageLists) continue;
        deps.push({
          workspace: workspace.workspaceName,
          dependencies: packageLists.dependencies,
          devDependencies: packageLists.devDependencies,
        });
      } catch {
        continue;
      }
    }

    postResponse(this.webview, msg.id, { deps });
  }

  private async handleInstallSkill(msg: RequestMessage): Promise<void> {
    const params = (msg.params ?? {}) as Record<string, unknown>;
    const filename = isString(params.filename) ? params.filename : '';
    const content = isString(params.content) ? params.content : '';
    if (!filename || !content) {
      postError(this.webview, msg.id, 'Missing filename or content');
      return;
    }

    const homeDir = process.env.HOME || process.env.USERPROFILE;
    if (!homeDir) {
      postError(this.webview, msg.id, 'Cannot determine home directory');
      return;
    }
    const targetPath = safeJoinUnder(path.join(homeDir, '.agents', 'skills'), filename.split('/'), { allowedExts: ['.md'] });
    if (!targetPath) {
      postError(this.webview, msg.id, 'Invalid filename');
      return;
    }

    try {
      const targetUri = vscode.Uri.file(targetPath);
      await vscode.workspace.fs.createDirectory(vscode.Uri.file(path.dirname(targetPath)));
      await vscode.workspace.fs.writeFile(targetUri, Buffer.from(content, 'utf8'));
      postResponse(this.webview, msg.id, { ok: true, path: targetUri.fsPath });
    } catch (error: unknown) {
      postError(this.webview, msg.id, error instanceof Error ? error.message : 'Install failed');
    }
  }

  private async handleInstallCatalogItem(msg: RequestMessage): Promise<void> {
    const params = (msg.params ?? {}) as Record<string, unknown>;
    const catalogPath = isString(params.path) ? params.path : '';
    const kind = isString(params.kind) ? params.kind : 'skill';
    const title = isString(params.title) ? params.title : '';
    if (!catalogPath || catalogPath.includes('..') || catalogPath.startsWith('/') || catalogPath.startsWith('\\')) {
      postError(this.webview, msg.id, 'Invalid catalog path');
      return;
    }

    try {
      const rawUrl = `https://raw.githubusercontent.com/github/awesome-copilot/main/${catalogPath}`;
      const parsedUrl = new URL(rawUrl);
      if (parsedUrl.hostname !== 'raw.githubusercontent.com' || !parsedUrl.pathname.startsWith('/github/awesome-copilot/')) {
        postError(this.webview, msg.id, 'Invalid catalog URL');
        return;
      }
      const response = await fetch(parsedUrl.toString(), { redirect: 'error' });
      if (!response.ok) throw new Error(`Failed to fetch: ${response.status}`);
      const content = await readCappedText(response);

      const homeDir = process.env.HOME || process.env.USERPROFILE;
      if (!homeDir) throw new Error('Cannot determine home directory');
      const subDir = kind === 'agent' ? 'agents' : 'skills';
      const slug = title.toLowerCase().replaceAll(/[^a-z0-9]+/g, '-').replaceAll(/-+/g, '-').replaceAll(/^-|-$/g, '');
      const filename = catalogPath.split('/').pop() || `${slug}.md`;

      const targetPath = safeJoinUnder(path.join(homeDir, '.agents', subDir), [slug, filename], { allowedExts: ['.md'] });
      if (!targetPath) throw new Error('Invalid path');

      const targetUri = vscode.Uri.file(targetPath);
      await vscode.workspace.fs.createDirectory(vscode.Uri.file(path.dirname(targetPath)));
      await vscode.workspace.fs.writeFile(targetUri, Buffer.from(content, 'utf8'));
      postResponse(this.webview, msg.id, { content, filename: `${slug}/${filename}` });
    } catch (error: unknown) {
      postError(this.webview, msg.id, error instanceof Error ? error.message : 'Install failed');
    }
  }

  private handleTriageSkills(msg: RequestMessage): void {
    const params = (msg.params ?? {}) as Record<string, unknown>;
    const clustersRaw = Array.isArray(params.clusters) ? params.clusters : [];

    const SKIP_PATTERNS = /^(how do i|what is|why is|fix this|fix the|clean up|rename|add types|explain|help me|can you|please|thanks|yes|no|ok|continue|go ahead|looks good)/i;

    const clusterSummaries = clustersRaw.slice(0, 200).map((cluster: unknown) => {
      const entry = cluster as Record<string, unknown>;
      return {
        id: isString(entry.id) ? entry.id : '',
        label: isString(entry.label) ? entry.label : '',
        occurrences: isNumber(entry.occurrences) ? entry.occurrences : 0,
        sessions: isNumber(entry.sessions) ? entry.sessions : 0,
        cancelRate: isNumber(entry.cancelRate) ? entry.cancelRate : 0,
        avgCorrectionTurns: isNumber(entry.avgCorrectionTurns) ? entry.avgCorrectionTurns : 0,
        workspaces: Array.isArray(entry.workspaces) ? entry.workspaces : [],
        examples: Array.isArray(entry.examples) ? (entry.examples as string[]).slice(0, 3) : [],
      };
    });

    const scored = clusterSummaries
      .filter(c => !SKIP_PATTERNS.test(c.label))
      .map(c => {
        const score = c.occurrences * 2 + c.sessions * 3 - c.cancelRate * 0.5 - c.avgCorrectionTurns;
        const verdict: 'strong' | 'maybe' | 'skip' = score >= 10 ? 'strong' : score >= 5 ? 'maybe' : 'skip';
        const slug = c.label.toLowerCase().replaceAll(/[^a-z0-9]+/g, '-').replaceAll(/-+/g, '-').replaceAll(/^-|-$/g, '');
        return {
          id: c.id,
          label: c.label,
          verdict,
          reason: `${c.occurrences} repetitions across ${c.sessions} sessions`,
          suggestedSkillName: slug || null,
          _cluster: clusterSummaries.find(cs => cs.id === c.id),
        };
      })
      .filter(c => c.verdict !== 'skip')
      .sort((a, b) => (b.verdict === 'strong' ? 1 : 0) - (a.verdict === 'strong' ? 1 : 0))
      .slice(0, 10);

    const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (wsRoot) {
      const outDir = path.join(wsRoot, '.ai-coach');
      fs.mkdirSync(outDir, { recursive: true });
      const lines = [
        '# Skill Triage Results',
        '',
        `> Generated ${new Date().toISOString()} by AI Engineer Coach`,
        '',
        ...scored.map(s => {
          const c = s._cluster;
          return [
            `## ${s.label}`,
            '',
            `- **Verdict**: ${s.verdict}`,
            `- **Suggested name**: \`${s.suggestedSkillName}\``,
            `- **Reason**: ${s.reason}`,
            ...(c ? [
              `- **Cancel rate**: ${c.cancelRate}%`,
              `- **Avg correction turns**: ${c.avgCorrectionTurns}`,
              '',
              '### Example prompts',
              '',
              ...c.examples.map(ex => `- "${ex}"`),
            ] : []),
            '',
          ].join('\n');
        }),
      ];
      fs.writeFileSync(path.join(outDir, 'skill-triage.md'), lines.join('\n'), 'utf8');
    }

    const result = scored.map(({ _cluster: _, ...rest }) => rest);
    postResponse(this.webview, msg.id, { triaged: result });
  }

  private async handleDiscoverCatalog(msg: RequestMessage): Promise<void> {
    try {
      const items = (await getCatalogItems()).map(item => ({
        ...item,
        relevanceScore: 0,
        matchReasons: [],
      }));
      postResponse(this.webview, msg.id, { items, totalScanned: items.length });
    } catch (error: unknown) {
      postError(this.webview, msg.id, error instanceof Error ? error.message : 'Failed to fetch catalog');
    }
  }

  private handleTriageCatalog(msg: RequestMessage): void {
    const params = (msg.params ?? {}) as Record<string, unknown>;
    const itemsRaw: unknown[] = Array.isArray(params.items) ? params.items : [];
    const candidates = itemsRaw.map((item: unknown) => {
      const entry = isRecord(item) ? item : {};
      return {
        id: toText(entry.id),
        kind: toText(entry.kind),
        title: toText(entry.title),
        description: toText(entry.description).slice(0, 120),
        category: toText(entry.category),
      };
    });

    const clustersRaw = Array.isArray(params.clusters) ? params.clusters : [];
    const clusterContext = clustersRaw.slice(0, 30).map((cluster: unknown) => {
      const entry = isRecord(cluster) ? cluster : {};
      return {
        label: toText(entry.label),
        occurrences: typeof entry.occurrences === 'number' ? entry.occurrences : 0,
        examples: getStringArray(entry.examples, 2),
      };
    });

    const context = this.getUserContext();
    const brief = [
      '# Catalog Triage Brief',
      '',
      `Languages: ${context.languages.join(', ') || 'unknown'}`,
      `Harnesses: ${context.harnesses.join(', ') || 'unknown'}`,
      `Topics: ${context.topics.join(', ') || 'unknown'}`,
      '',
      '## Workflow Patterns',
      '',
      ...clusterContext.map(c => `- **${c.label}** (${c.occurrences}x) — ${c.examples.join('; ')}`),
      '',
      '## Catalog Candidates',
      '',
      ...candidates.map(c => `- [${c.kind}] **${c.title}**: ${c.description}`),
      '',
      'Pick the top 5 catalog items that directly help with this developer\'s workflow patterns.',
    ].join('\n');
    const briefPath = writeAgentBrief('catalog', 'triage-brief.md', brief);
    if (!briefPath) { postError(this.webview, msg.id, 'No workspace folder open'); return; }
    postResponse(this.webview, msg.id, { items: [], agentBrief: briefPath });
  }

  private handleReviewContextFiles(msg: RequestMessage): void {
    if (!this.analyzer) {
      postError(this.webview, msg.id, 'Analyzer not ready.');
      return;
    }

    const params = (msg.params ?? {}) as Record<string, unknown>;
    const maxCount = typeof params.count === 'number' ? Math.min(Math.max(1, params.count), 20) : 5;
    const workspaceIds = Array.isArray(params.workspaceIds) ? (params.workspaceIds as string[]).slice(0, maxCount) : [];
    if (workspaceIds.length === 0) {
      postError(this.webview, msg.id, 'No workspaces specified.');
      return;
    }

    const payloads = this.analyzer.getContextReviewPayload(workspaceIds);
    postEvent(this.webview, 'reviewProgress', { phase: 'start', workspaces: payloads.map(payload => ({ id: payload.workspaceId, name: payload.workspaceName })) });
    if (payloads.length === 0) {
      postError(this.webview, msg.id, 'Could not resolve workspace roots.');
      return;
    }

    const workspaceData = payloads.map(payload => {
      const contextSection = payload.contextFiles.length > 0
        ? payload.contextFiles.map(file => {
          const content = file.content || '(empty)';
          const truncated = content.length > 3000 ? content.slice(0, 3000) + '\n...(truncated)' : content;
          return `### ${file.path} (${file.lines} lines)\n\n\`\`\`\n${truncated}\n\`\`\``;
        }).join('\n\n')
        : '(No context files found)';

      return [
        `## ${payload.workspaceName}`,
        '',
        `Harness: ${payload.harness}`,
        '',
        '### File tree',
        '',
        '```',
        payload.fileTree || '(not available)',
        '```',
        '',
        payload.readmeSnippet ? `### README\n\n${payload.readmeSnippet}\n` : '',
        '### Context files',
        '',
        contextSection,
      ].join('\n');
    }).join('\n\n---\n\n');

    const brief = [
      '# Context File Review Brief',
      '',
      `> Generated ${new Date().toISOString()} by AI Engineer Coach`,
      '',
      'Evaluate how well the context files prepare AI coding agents to work in these projects.',
      'Score each category 0-100: clarity, specificity, structure, completeness, staleness, redundancy, actionability.',
      '',
      workspaceData,
    ].join('\n');

    const briefPath = writeAgentBrief('context-review', 'review-brief.md', brief);
    if (!briefPath) { postError(this.webview, msg.id, 'No workspace folder open'); return; }
    postResponse(this.webview, msg.id, { reviews: [], agentBrief: briefPath });
  }

  private getUserContext(): { languages: string[]; harnesses: string[]; topics: string[]; workspaces: string[] } {
    if (!this.parseResult) {
      return { languages: [], harnesses: [], topics: [], workspaces: [] };
    }

    const sessions = this.parseResult.sessions;
    const langCounts = new Map<string, number>();
    for (const session of sessions) {
      for (const request of session.requests) {
        for (const block of [...request.aiCode, ...request.userCode]) {
          if (block.language && block.language !== 'unknown' && block.language !== 'text') {
            langCounts.set(block.language, (langCounts.get(block.language) || 0) + block.loc);
          }
        }
      }
    }

    const languages = Array.from(langCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(entry => entry[0]);
    const harnesses = Array.from(new Set(sessions.map(session => session.harness))).filter(Boolean);
    const workspaces = Array.from(new Set(sessions.map(session => session.workspaceName))).filter(Boolean).slice(0, 10);

    const topicCounts = new Map<string, number>();
    const topicKeywords = [
      'test', 'deploy', 'docker', 'kubernetes', 'ci', 'cd', 'api', 'auth', 'database',
      'migration', 'refactor', 'debug', 'security', 'performance', 'accessibility',
      'react', 'vue', 'angular', 'node', 'python', 'rust', 'go', 'java', 'swift',
      'terraform', 'bicep', 'azure', 'aws', 'gcp', 'nextjs', 'django', 'flask',
      'express', 'fastapi', 'graphql', 'rest', 'grpc', 'mongodb', 'postgres', 'redis',
      'webpack', 'vite', 'eslint', 'prettier', '.net', 'csharp', 'blazor',
    ];
    for (const session of sessions) {
      for (const request of session.requests) {
        const lower = request.messageText.toLowerCase();
        for (const keyword of topicKeywords) {
          if (lower.includes(keyword)) {
            topicCounts.set(keyword, (topicCounts.get(keyword) || 0) + 1);
          }
        }
      }
    }

    const topics = Array.from(topicCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 15)
      .map(entry => entry[0]);

    return { languages, harnesses, topics, workspaces };
  }

  private resolveWorkspaceRoot(workspace: Workspace): string | null {
    const wsJson = path.join(workspace.path, 'workspace.json');
    try {
      const data = readJsonRecord(wsJson);
      if (data) {
        const raw = isString(data.folder) ? data.folder : isString(data.workspace) ? data.workspace : '';
        const decoded = fileUriToPath(raw).replace(/\/+$/, '');
        if (decoded && fs.existsSync(decoded)) return decoded;
      }
    } catch {
      // Ignore and fall through.
    }

    const wsYaml = path.join(workspace.path, 'workspace.yaml');
    try {
      const yamlText = fs.readFileSync(wsYaml, 'utf-8');
      const folderMatch = yamlText.match(/folder:\s*['"]?([^'"\n]+)/);
      if (folderMatch) {
        const decoded = fileUriToPath(folderMatch[1]).replace(/\/+$/, '');
        if (fs.existsSync(decoded)) return decoded;
      }
    } catch {
      // Ignore and fall through.
    }

    if (fs.existsSync(path.join(workspace.path, 'package.json'))) {
      return workspace.path;
    }

    return null;
  }

  private resolveWorkspaceRoots(): Array<{ workspaceId: string; workspaceName: string; rootPath: string }> {
    if (!this.parseResult) return [];

    const roots: Array<{ workspaceId: string; workspaceName: string; rootPath: string }> = [];
    for (const [, workspace] of this.parseResult.workspaces) {
      const rootPath = this.resolveWorkspaceRoot(workspace);
      if (rootPath) {
        roots.push({ workspaceId: workspace.id, workspaceName: workspace.name, rootPath });
      }
    }
    return roots;
  }

  private hasFile(filePath: string): boolean {
    try {
      return fs.existsSync(filePath);
    } catch {
      return false;
    }
  }

  private readDirectoryEntries(dirPath: string, include: (entry: string) => boolean, mapEntry: (entry: string) => string = entry => entry): string[] {
    try {
      if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) return [];
      return fs.readdirSync(dirPath).filter(include).map(mapEntry);
    } catch {
      return [];
    }
  }

  private getGitHubRemote(rootPath: string): string | null {
    try {
      const configPath = path.join(rootPath, '.git', 'config');
      const gitConfig = fs.readFileSync(configPath, 'utf-8');
      const remoteMatch = gitConfig.match(/url\s*=\s*(?:https?:\/\/github\.com\/|git@github\.com:)([^/\s]+\/[^/\s.]+)/);
      return remoteMatch ? remoteMatch[1].replace(/\.git$/, '') : null;
    } catch {
      return null;
    }
  }

  private getRepoContextFiles(rootPath: string): string[] {
    const contextFiles = this.readDirectoryEntries(
      path.join(rootPath, '.github', 'agents'),
      entry => entry.endsWith('.yml') || entry.endsWith('.yaml') || entry.endsWith('.md'),
      entry => `agents/${entry}`,
    );

    if (this.hasFile(path.join(rootPath, '.github', 'copilot-setup-steps.yml'))) {
      contextFiles.push('copilot-setup-steps.yml');
    }
    if (this.hasFile(path.join(rootPath, '.github', 'copilot-instructions.md'))) {
      contextFiles.push('copilot-instructions.md');
    }

    return contextFiles;
  }

  private getRepoWorkflows(rootPath: string): string[] {
    return this.readDirectoryEntries(
      path.join(rootPath, '.github', 'workflows'),
      entry => entry.endsWith('.yml') || entry.endsWith('.yaml'),
    );
  }

  private getRepoAgenticWorkflows(rootPath: string): string[] {
    return this.readDirectoryEntries(
      path.join(rootPath, '.github', 'aw'),
      entry => entry.endsWith('.yml') || entry.endsWith('.yaml') || entry.endsWith('.md'),
    );
  }

  private scanWorkspaceRepo(workspace: { workspaceName: string; rootPath: string }): {
    workspace: string;
    remote: string | null;
    contextFiles: string[];
    workflows: string[];
    agenticWorkflows: string[];
  } {
    return {
      workspace: workspace.workspaceName,
      remote: this.getGitHubRemote(workspace.rootPath),
      contextFiles: this.getRepoContextFiles(workspace.rootPath),
      workflows: this.getRepoWorkflows(workspace.rootPath),
      agenticWorkflows: this.getRepoAgenticWorkflows(workspace.rootPath),
    };
  }

  private async getGitHubAccessToken(requestAuth: boolean): Promise<string | undefined> {
    try {
      const session = await vscode.authentication.getSession('github', ['repo', 'read:org'], { createIfNone: requestAuth });
      return session?.accessToken;
    } catch {
      return undefined;
    }
  }

  private isCopilotLogin(login: string | undefined): boolean {
    return login?.toLowerCase()?.includes('copilot') === true ||
      login === 'github-actions[bot]' ||
      login?.startsWith('copilot-swe-agent') === true;
  }

  private async fetchCopilotPrStats(owner: string, repo: string, headers: Record<string, string>): Promise<{
    total: number;
    assignedToCopilot: number;
    reviewedByCopilot: number;
  }> {
    const stats = { total: 0, assignedToCopilot: 0, reviewedByCopilot: 0 };
    try {
      const prResponse = await fetch(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?state=all&per_page=50&sort=updated&direction=desc`,
        { headers, redirect: 'error' },
      );
      if (!prResponse.ok) return stats;

      const prs = await prResponse.json() as Array<{
        user?: { login?: string };
        assignees?: Array<{ login?: string }>;
        requested_reviewers?: Array<{ login?: string }>;
      }>;
      stats.total = prs.length;
      for (const pr of prs) {
        const isCopilotAuthor = this.isCopilotLogin(pr.user?.login);
        const isCopilotAssignee = pr.assignees?.some(assignee => this.isCopilotLogin(assignee.login)) === true;
        if (isCopilotAuthor || isCopilotAssignee) stats.assignedToCopilot++;

        const isCopilotReviewer = pr.requested_reviewers?.some(reviewer => this.isCopilotLogin(reviewer.login)) === true;
        if (isCopilotReviewer) stats.reviewedByCopilot++;
      }
    } catch {
      // Ignore GitHub API failures.
    }
    return stats;
  }

  private async fetchGitHubCount(url: string, headers: Record<string, string>): Promise<number | null> {
    try {
      const response = await fetch(url, { headers, redirect: 'error' });
      if (!response.ok) return null;
      const data = await response.json() as { total_count?: number } | Array<unknown>;
      if (Array.isArray(data)) return data.length;
      return isRecord(data) && isNumber(data.total_count) ? data.total_count : 0;
    } catch {
      return null;
    }
  }

  private async fetchCollaboratorStats(owner: string, repo: string, headers: Record<string, string>): Promise<Array<{ total: number; withCopilot: number }>> {
    try {
      const collabResponse = await fetch(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/collaborators?per_page=100`,
        { headers, redirect: 'error' },
      );
      if (!collabResponse.ok) return [];
      const collaborators = await collabResponse.json() as Array<{ login?: string }>;
      return [{ total: collaborators.length, withCopilot: 0 }];
    } catch {
      return [];
    }
  }

  private handleGetSdlcToolAnalysis(msg: RequestMessage): void {
    if (!this.parseResult) {
      postResponse(this.webview, msg.id, { mcpServers: [], toolCounts: {} });
      return;
    }

    const sdlcServerMap: Record<string, { label: string; category: string }> = {
      'github': { label: 'GitHub', category: 'Source Control' },
      'atlassian': { label: 'Atlassian (Jira/Confluence)', category: 'Project Management' },
      'jira': { label: 'Jira', category: 'Project Management' },
      'azure-devops': { label: 'Azure DevOps', category: 'DevOps' },
      'azuredevops': { label: 'Azure DevOps', category: 'DevOps' },
      'azure_mcp': { label: 'Azure', category: 'Cloud' },
      'linear': { label: 'Linear', category: 'Project Management' },
      'slack': { label: 'Slack', category: 'Communication' },
      'sentry': { label: 'Sentry', category: 'Error Tracking' },
      'datadog': { label: 'Datadog', category: 'Monitoring' },
      'playwright': { label: 'Playwright', category: 'Testing' },
      'docker': { label: 'Docker', category: 'Containers' },
      'kubernetes': { label: 'Kubernetes', category: 'Containers' },
      'postgres': { label: 'PostgreSQL', category: 'Database' },
      'mysql': { label: 'MySQL', category: 'Database' },
      'supabase': { label: 'Supabase', category: 'Backend' },
      'vercel': { label: 'Vercel', category: 'Deployment' },
      'netlify': { label: 'Netlify', category: 'Deployment' },
      'figma': { label: 'Figma', category: 'Design' },
      'notion': { label: 'Notion', category: 'Documentation' },
      'confluence': { label: 'Confluence', category: 'Documentation' },
      'grafana': { label: 'Grafana', category: 'Monitoring' },
      'pagerduty': { label: 'PagerDuty', category: 'Incident Management' },
      'snyk': { label: 'Snyk', category: 'Security' },
      'sonarqube': { label: 'SonarQube', category: 'Code Quality' },
      'circleci': { label: 'CircleCI', category: 'CI/CD' },
      'jenkins': { label: 'Jenkins', category: 'CI/CD' },
      'terraform': { label: 'Terraform', category: 'Infrastructure' },
      'pulumi': { label: 'Pulumi', category: 'Infrastructure' },
      'mslearnmcp': { label: 'Microsoft Learn', category: 'Documentation' },
    };

    const params = (msg.params ?? {}) as Record<string, unknown>;
    const filter = params.filter ? validateDateFilter(params.filter as Record<string, unknown>) : undefined;

    const mcpServerCounts = new Map<string, number>();
    const filteredSessions = this.parseResult.sessions.filter(session => {
      if (!this.matchesWorkspace(session, filter?.workspaceId)) return false;
      if (filter?.harness && session.harness !== filter.harness) return false;
      return true;
    });

    for (const session of filteredSessions) {
      for (const request of session.requests) {
        for (const tool of request.toolsUsed) {
          if (!tool.startsWith('mcp_')) continue;
          const rest = tool.slice(4);
          const underscoreIdx = rest.indexOf('_');
          const serverId = underscoreIdx > 0 ? rest.slice(0, underscoreIdx) : rest;
          mcpServerCounts.set(serverId, (mcpServerCounts.get(serverId) || 0) + 1);
        }
      }
    }

    const mcpServers = Array.from(mcpServerCounts.entries()).map(([serverId, toolCalls]) => {
      const info = sdlcServerMap[serverId];
      return {
        id: serverId,
        label: info?.label || serverId,
        category: info?.category || 'Other',
        toolCalls,
        isSdlcRelevant: !!info,
      };
    }).sort((a, b) => b.toolCalls - a.toolCalls);

    postResponse(this.webview, msg.id, { mcpServers });
  }

  private handleGetSdlcRepoScan(msg: RequestMessage): void {
    const roots = this.resolveWorkspaceRoots();
    const wsActivity = new Map<string, number>();
    if (this.parseResult) {
      for (const session of this.parseResult.sessions) {
        const existing = wsActivity.get(session.workspaceId) || 0;
        const ts = session.lastMessageDate || session.creationDate || 0;
        if (ts > existing) wsActivity.set(session.workspaceId, ts);
      }
    }

    const sortedRoots = roots.sort((a, b) => (wsActivity.get(b.workspaceId) || 0) - (wsActivity.get(a.workspaceId) || 0));
    const repos = sortedRoots.map(workspace => this.scanWorkspaceRepo(workspace));
    postResponse(this.webview, msg.id, { repos });
  }

  private async handleGetSdlcGitHubData(msg: RequestMessage): Promise<void> {
    const params = (msg.params ?? {}) as Record<string, unknown>;
    const owner = isString(params.owner) ? params.owner : '';
    const repo = isString(params.repo) ? params.repo : '';
    if (!owner || !repo) {
      postError(this.webview, msg.id, 'Missing owner/repo');
      return;
    }
    if (owner !== '_auth_' && (!/^[A-Za-z0-9._-]+$/.test(owner) || !/^[A-Za-z0-9._-]+$/.test(repo))) {
      postError(this.webview, msg.id, 'Invalid owner/repo');
      return;
    }

    const isAuthProbe = owner === '_auth_';
    const token = await this.getGitHubAccessToken(isAuthProbe && params.requestAuth === true);
    if (!token) {
      postResponse(this.webview, msg.id, {
        authRequired: true,
        error: 'GitHub authentication required. Sign in to see PR and agent data.',
      });
      return;
    }

    if (isAuthProbe) {
      postResponse(this.webview, msg.id, { authRequired: false });
      return;
    }

    const headers: Record<string, string> = {
      'Authorization': `Bearer ${token}`,
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    const previewHeaders: Record<string, string> = {
      ...headers,
      'X-GitHub-Api-Version': '2026-03-10',
    };

    const results = {
      copilotPrs: await this.fetchCopilotPrStats(owner, repo, headers),
      codingAgentRuns: await this.fetchGitHubCount(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/copilot/coding-agent/runs?per_page=100`,
        previewHeaders,
      ),
      agentTasks: await this.fetchGitHubCount(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/agent-tasks?per_page=100`,
        previewHeaders,
      ),
      collaborators: await this.fetchCollaboratorStats(owner, repo, headers),
    };

    postResponse(this.webview, msg.id, results);
  }
}
