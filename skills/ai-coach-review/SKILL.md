---
name: ai-coach-review
description: Analyze prompt quality, code review, context provision, and tool/workflow mastery from AI Engineer Coach session data. Reads .ai-coach/ briefs, tracks improvement across runs, and writes actionable recommendations.
---

# AI Coach Review

Continuous improvement loop across four practice areas. Prompt quality and code review are the
highest-leverage; context provision and tool mastery are the systemic layers that make the first
two compound.

## When to Use

- After opening the AI Engineer Coach dashboard (it auto-exports to `.ai-coach/`)
- On a schedule to track improvement over time
- When you want to improve prompting, code review, context engineering, or tooling habits

## Inputs

| File | Contains |
|---|---|
| `.ai-coach/prompt-outcomes.md` | Prompts paired with outcome signals (corrections, cancellations, LOC, elapsed) |
| `.ai-coach/code-review-patterns.md` | Recurring edit patterns, hotspot files, language breakdown |
| `.ai-coach/context-tooling.md` | Per-workspace context-provision and tool/skill adoption rates |

## Steps

1. Read all three input files above.
2. **Check for prior runs.** If any `.ai-coach/*-recommendations.md` already exist, read them first. Each new run must open with a status-tracking table: for every prior recommendation, mark `applied` / `still open` / `regressed` and cite the evidence from the current data. Note the dataset delta (prompt count vs last run) — if the data barely moved, say so and label findings "carried forward and verified," not new.
3. Produce **four** recommendation files. Each must be specific, cite the developer's own prompts/files/workspaces, and focus on patterns over individual incidents.

### Section 1 — Prompt Quality → `.ai-coach/prompt-recommendations.md`
- Compare effective vs struggling prompts. What makes successful prompts succeed (length, file refs, specificity, where in the session they land)?
- Top 3 actionable improvements with before/after using the developer's actual prompts.
- Workspace-specific notes when patterns differ by project.

### Section 2 — Code Review → `.ai-coach/code-review-recommendations.md`
- Recurring edit patterns that should become rules or instructions.
- Frequently-edited files that need better tests, specs, or clearer interfaces.
- Anti-pattern rules worth adding (point at `/ai-coach-rule-factory`).

### Section 3 — Context Provision → `.ai-coach/context-recommendations.md`
- From `context-tooling.md`: flag workspaces with low file-ref or custom-instruction rates, or missing a CLAUDE.md.
- Identify context the developer re-types across prompts that should move into a persistent layer (CLAUDE.md, instruction files, `@import` sub-files).
- For each gap, name the file to create/edit and the specific lines to add (codebase map, conventions, the "done" bar for reviews).

### Section 4 — Tool & Workflow Mastery → `.ai-coach/tooling-recommendations.md`
- From `context-tooling.md`: flag low skill / slash-command / agent-mode adoption where repeated workflows exist.
- Suggest specific skills or slash commands to create for recurring tasks (cross-reference `skill-triage.md` if present).
- Note tool leverage left unused (e.g. plan mode, parallel agents) relevant to the developer's work.

## Guidelines

- Be specific — reference actual prompts, files, and workspaces from the data.
- If data is sparse (< 20 prompts) or unchanged from the last run, say so plainly and recommend running more sessions before drawing conclusions.
- Prompt quality and code review are the priority; lead with them. But always produce all four files — context and tooling are where a strong prompter's remaining gains live.
- Track improvement run-over-run. A recommendation isn't "fixed" until the data confirms it; mark it "open" otherwise.
- Recommendations must be immediately actionable — name the file, the line, the before/after. No vague advice.
