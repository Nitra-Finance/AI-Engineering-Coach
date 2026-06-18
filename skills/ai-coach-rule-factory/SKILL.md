---
name: ai-coach-rule-factory
description: Generate AI Engineer Coach detection rules in DSL from outcome data or natural language descriptions. Reads .ai-coach/ briefs and recommendations, produces valid .md rule files.
---

# AI Coach Rule Factory

Generate detection rules that the AI Engineer Coach extension runs deterministically.

## When to Use

- After running `/ai-coach-review` to get recommendations — this skill codifies them into rules
- When you want to detect a specific anti-pattern in your AI coding sessions
- When you notice a recurring issue that should be caught automatically

## Steps

1. Read the input — either:
   - `.ai-coach/prompt-recommendations.md` and `.ai-coach/code-review-recommendations.md` (from the coach skill)
   - `.ai-coach/prompt-outcomes.md` for raw outcome data
   - Or a natural language description from the user
2. For each pattern worth codifying, write a rule file following the format below.
3. Write each rule to `<workspace>/.ai-engineer-coach/rules/<rule-id>.md`
4. Validate: every rule must have all required sections and a working `detect` block.

## Rule File Format

```markdown
---
id: kebab-case-id
name: Human-Readable Name
group: prompt-quality | session-hygiene | code-review | tool-mastery | context-management
severity: low | medium | high
scope: requests | sessions
version: 1
tags: [tag1, tag2]
thresholds:
  key: number
---

# Description
What this rule detects — one paragraph.

# When Triggered
{{count}} of {{total}} requests ({{pct}}) matched. Use {{extra.keyName}} for reduce values.

# How to Improve
Actionable advice — what the developer should do differently.

# Examples
"{{message}}" — short template showing a matched row.

# Detection Logic
\`\`\`detect
scan: requests | sessions
match: <boolean expression filtering rows>
aggregate: count | ratio
<reduceKey>: <expression over matched/all/allReqs/allSessions>
emitCount: <number override for displayed count>
emitTotal: <number override for displayed total>
check: <boolean trigger condition using count, total, ratio, reduce keys>
examples: "{{messageText | truncate:80}}"
severity: <optional boolean for dynamic severity upgrade>
\`\`\`

# Tests
\`\`\`test
{messageText: "short", messageLength: 5} -> triggered
{messageText: "A detailed prompt with context", messageLength: 30} -> clean
\`\`\`
```

## DSL Reference

### Row Fields (scope: requests)
messageText, messageLength, timestamp, totalElapsed, modelId, agentMode, agentName,
slashCommand, referencedFiles (array), customInstructions (array), skillsUsed (array),
toolsUsed (array), toolConfirmations (array), aiCode (array of {language, loc}),
userCode (array), isCanceled (boolean), sessionId, workspaceName, reasoningEffort,
workType, editedFiles (array), responseLength, promptTokens, completionTokens

### Row Fields (scope: sessions)
sessionId, workspaceName, requestCount, requests (array), harness,
creationDate, lastMessageDate, hasDevcontainer, customInstructionsBytes

### Operators
AND, OR, NOT, ==, !=, >, <, >=, <=, +, -, *, /

### Functions
- **String**: length(), contains(), matches(), startsWith(), endsWith(), trim(), upper(), lower()
- **Math**: abs(), floor(), ceil(), round(), min(a,b), max(a,b)
- **Date**: hour(), dayOfWeek(), month(), year()
- **Array**: includes(), some(), count(), sum(), avg(), unique(), flatUnique(), first()
- **Counting**: countWhere(arr, field, op, value), someWhere(arr, field, value), avgField(arr, field), sumField(arr, field), flatCount(arr, field)
- **Specialized**: hasProfanity(text), hasConstraint(text), matchesAny(text, patterns), capsWordRatio(text, minWords), isSpecDriven(requests), isStructured(request), hasPlanUsage(requests), sumAiLoc(requests), duplicateGroups(reqs, minKeyLen, minCount), modelStats(reqs), yoloStats(reqs)

### Match Expression Examples
```
messageLength < 30 AND messageLength > 0
isCanceled == true
referencedFiles.length == 0 AND messageLength > 50
hour(timestamp) >= 0 AND hour(timestamp) < 5
agentMode == "agent" AND toolsUsed.length == 0
```

### Reduce Expression Examples
```
dupes: duplicateGroups(matched, 10, 3)
avgLen: avgField(matched, "messageLength")
models: modelStats(allReqs)
```

### Check Expression Examples
```
ratio > 0.3 AND count > 10
count >= thresholds.minDuplicates
dupes.totalDupes >= 5
```

## Example Rules

### Simple ratio rule
```markdown
---
id: lazy-prompting
name: Lazy Prompting
group: prompt-quality
severity: medium
scope: requests
version: 1
thresholds:
  minChars: 30
  maxRatio: 0.3
  minSample: 10
---
# Description
Detects requests with very short prompts that lack sufficient context.
# When Triggered
{{count}} requests ({{pct}}) are under {{extra.minChars}} characters.
# How to Improve
Provide more context: describe intent, constraints, and expected output.
# Detection Logic
\`\`\`detect
scan: requests
match: messageLength < thresholds.minChars AND messageLength > 0
aggregate: ratio
check: ratio > thresholds.maxRatio AND count > thresholds.minSample
examples: "{{messageText | truncate:80}}" ({{messageLength}} chars)
\`\`\`
```

### Reduce + dynamic severity rule
```markdown
---
id: repeated-prompts
name: Repeated Prompts
group: prompt-quality
severity: medium
scope: requests
version: 1
thresholds:
  minDuplicates: 3
  highThreshold: 20
---
# Description
Detects near-duplicate prompts that waste quota.
# When Triggered
{{count}} requests are near-duplicates across {{extra.distinctCount}} distinct prompts.
# How to Improve
Rephrase instead of retrying the same message.
# Detection Logic
\`\`\`detect
scan: requests
match: messageLength > 0
aggregate: count
dupes: duplicateGroups(matched, 10, thresholds.minDuplicates)
emitCount: dupes.totalDupes
emitTotal: total
distinctCount: dupes.distinctCount
check: dupes.totalDupes >= thresholds.minDuplicates
severity: dupes.totalDupes > thresholds.highThreshold
examples: "{{messageText | truncate:60}}"
\`\`\`
```

## Guidelines

- Rule IDs must be unique kebab-case. Prefix custom rules with the workspace name to avoid collisions.
- Keep thresholds tunable — put magic numbers in the `thresholds:` frontmatter, reference as `thresholds.keyName` in DSL.
- The `check` expression is the trigger gate — make it require a minimum sample size to avoid false positives on small datasets.
- Include `# Tests` with at least 2 test cases (one triggered, one clean).
- Match the existing rule style — concise descriptions, actionable improvement advice.
- Write to `<workspace>/.ai-engineer-coach/rules/` — the extension auto-loads project rules on next open.
