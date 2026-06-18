---
name: ai-coach-review
description: Analyze prompt quality and code review patterns from AI Engineer Coach session data. Reads .ai-coach/ briefs, identifies improvement patterns, and writes actionable recommendations.
---

# AI Coach Review

Continuous improvement loop for prompt quality and code review patterns.

## When to Use

- After opening the AI Engineer Coach dashboard (it auto-exports to `.ai-coach/`)
- On a schedule to track improvement over time
- When you want to improve your prompting habits or code review practices

## Steps

1. Read `.ai-coach/prompt-outcomes.md` — this contains your prompts paired with outcome signals (corrections, cancellations, LOC produced, elapsed time).
2. Read `.ai-coach/code-review-patterns.md` — this contains recurring edit patterns, hotspot files, and language breakdown.
3. Analyze the effective prompts vs struggling prompts:
   - What makes successful prompts work? (length, specificity, file references, context)
   - What causes corrections? (ambiguity, missing context, wrong scope)
   - Are there workspace-specific patterns?
4. Analyze the code review patterns:
   - Which files are edited repeatedly? Do they need better specs or tests?
   - What languages have the highest correction rate?
   - Are there recurring types of fixes that should be codified in project instructions?
5. Write recommendations to `.ai-coach/prompt-recommendations.md` with:
   - Top 3 specific, actionable improvements for prompt quality
   - Before/after examples using the developer's own prompts
   - Suggested CLAUDE.md or project instruction updates
6. Write recommendations to `.ai-coach/code-review-recommendations.md` with:
   - Recurring patterns that should become rules or instructions
   - Files that need attention (test coverage, documentation, clear interfaces)
   - Suggested anti-pattern rules to add

## Guidelines

- Be specific — reference actual prompts and workspaces from the data.
- Focus on patterns, not individual incidents.
- Recommendations should be immediately actionable — not vague advice.
- If data is sparse (< 20 prompts), say so and suggest running more sessions first.
- Compare across workspaces when the developer works on multiple projects.
- Track improvement: if previous recommendations exist, note what got better.
