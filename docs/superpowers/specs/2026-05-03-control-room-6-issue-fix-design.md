# Control Room — 6-Issue Fix Design

**Date:** 2026-05-03
**Project:** `/Users/pluto/Documents/hackathon-prep/control-room/`
**Approach:** Surgical fixes (Approach A) — targeted changes at each root cause, no structural rewrites.

**Audit lenses:** Data Engineer (pipeline/data flow), Data Scientist (scoring/ranking), Designer (layout/UX).

---

## Issue 1: Short Figures in Charts

**Problem:** Charts show raw numbers (2,758,615) instead of abbreviated figures (2.76M). `formatGaugeValue()` in `orchestrator.ts:38-43` only applies to gauge configs. Line/bar/area charts get unformatted values from Claude.

**Root cause:** Formatting is applied selectively (gauge only) rather than universally at the render boundary.

**Fix:** Create `server/format-numbers.ts` exporting `shortFigure(n)` and `injectFormatters(echartsOption)`.

- `shortFigure(n)`: >=1B -> "X.XB", >=1M -> "X.XM", >=1K -> "X.XK", else round to 2 decimals. Extracted from existing `formatGaugeValue()`.
- `injectFormatters(option)`: Walks the ECharts option and injects:
  - `yAxis[].axisLabel.formatter` for value-type axes
  - `xAxis[].axisLabel.formatter` for value-type axes (not category/time)
  - `tooltip.valueFormatter` for hover values
  - `series[].label.formatter` for data labels when `label.show: true`
  - `gauge detail.formatter` (consolidating existing logic)

**Call site:** `renderEChartsConfig()` in `agent-runner.ts`, applied to every option before it hits the browser.

**Why post-process, not prompt:** Claude sometimes formats, sometimes doesn't. Post-processing is deterministic.

**Eval impact:** Pillar F (Fidelity) in `eval-vision.ts` already rewards K/M formatting. Scores should rise without extra iterations.

---

## Issue 2: Unique Dimensions per Chart

**Problem:** Top-left (Line Chart — AUM Actual vs Target) and bottom-right (Area Chart — AUM trend) show the same dimension. The ranker deduplicates viz *types* but not query *entities*.

**Root cause:** `ranker.ts` penalizes same-category (-0.35) and same-echartsType (-0.15), but Line and Area are different echartsTypes in the same "trend" category. The soft penalty isn't enough. More fundamentally, the assignment stage doesn't partition entities across agents.

**Fix:** Add a dimension partitioner between RANK and ASSIGN in the orchestrator.

### Part A — Entity extraction
Already exists: `parseQueryLocal()` extracts entities. "revenue and churn" -> `["revenue", "churn"]`.

### Part B — Dimension grid
Cross entities with viz categories to produce candidate dimensions:

| | revenue | churn | revenue x churn |
|---|---|---|---|
| trend | revenue over time | churn over time | — |
| comparison | revenue by segment | — | revenue vs churn |
| composition | revenue breakdown | churn breakdown | — |
| gauge | current revenue | current churn rate | — |

Each cell is a `(entity, category)` dimension. The partitioner scores cells against ranked viz types and selects the top 4.

### Part C — Agent assignment constraint
Each agent gets a unique dimension. `AgentSpec.goals` gets specific goals like "Show monthly churn rate trend over 2025" instead of generic "analyze revenue and churn." `AgentSpec.dataSlice` narrows to relevant table/columns.

### Part D — Hard constraint in ranker
Add `dimensionId` field to `VizScore`. The selection loop in `rankVizTypes()` (lines 311-344) adds a hard reject: never select two candidates with the same `dimensionId`. Replaces the soft penalty for this axis.

### Fallback
Single-entity queries ("show me revenue") assign 4 different viz categories for that entity: trend, composition, comparison, gauge.

---

## Issue 3: Single Chat Interface

**Problem:** Two rendering paths for synthesis — `AgentNarrative.tsx` below the grid and `CopilotSidebar` on the right. Redundant conclusions in two locations.

**Root cause:** AgentNarrative was built as a standalone narrative view before CopilotKit was integrated. Both consume the same `TEXT_MESSAGE_*` events.

**Fix:**

### Part A — Delete AgentNarrative
Remove `AgentNarrative.tsx` from `src/components/` and its import/render in `App.tsx`.

### Part B — Layout shift
The `.compositor-area` simplifies to header + grid, taking full left-column height. Sidebar stays on the right as CopilotKit's `CopilotSidebar`. No other layout changes.

### Part C — Run history moves to chat
Historical run navigation (previously `onSelectRun` in AgentNarrative) moves into the CopilotKit sidebar via collapsible message groups (see Issue 5). The chat history *is* the run navigator.

**What stays the same:** Synthesis generation in `orchestrator.ts`, `TEXT_MESSAGE_*` emit, CopilotKit message rendering.

---

## Issue 4: Agent Iterations as Tool Calls

**Problem:** Ralph emits iteration updates as `TEXT_MESSAGE_*` — flat text that streams into chat indistinguishably from the final synthesis.

**Root cause:** The emit protocol doesn't use AG-UI's structured tool call events.

**Fix:** One tool call per agent lifecycle.

### Part A — Tool call lifecycle
When an agent starts in BUILD stage:
```
TOOL_CALL_START { toolCallId: "agent-0", toolName: "build-panel" }
TOOL_CALL_ARGS  { toolCallId: "agent-0", args: '{ "vizType": "Line Chart", "dimension": "revenue trend" }' }
```

Each iteration emits streaming chunks (AG-UI `TOOL_CALL_CHUNK`):
```
TOOL_CALL_CHUNK { toolCallId: "agent-0", delta: "iter 1: PQI=0.32 [Q=0.1 D=0.3 F=0.5 I=0.4 A=0.6 P=0.3]\n" }
TOOL_CALL_CHUNK { toolCallId: "agent-0", delta: "iter 2: PQI=0.45 ↑\n" }
TOOL_CALL_CHUNK { toolCallId: "agent-0", delta: "iter 3: regression (0.38 vs 0.45). Reverted.\n" }
```

When agent finishes:
```
TOOL_CALL_END    { toolCallId: "agent-0" }
TOOL_CALL_RESULT { toolCallId: "agent-0", result: "Line Chart converged at PQI=0.72 after 3 iterations" }
```

### Part B — Encoder helpers
Add to `agent.ts` createEmitter: `emitToolStart(agentId)`, `emitToolArgs(agentId, vizType, dimension)`, `emitToolChunk(agentId, text)`, `emitToolEnd(agentId)`, `emitToolResult(agentId, summary)`. Ralph calls these instead of `emitMessage()`. Uses AG-UI EventType enum values: `TOOL_CALL_START`, `TOOL_CALL_ARGS`, `TOOL_CALL_CHUNK`, `TOOL_CALL_END`, `TOOL_CALL_RESULT`.

### Part C — CopilotKit rendering
CopilotKit renders `TOOL_CALL_*` as collapsible cards by default — tool name as header, content inside, spinner while in-progress. Four parallel tool calls = four collapsible cards. No custom React components needed.

### Part D — Synthesis stays as TEXT_MESSAGE
After all 4 tool calls complete, ANSWER stage emits synthesis as `TEXT_MESSAGE_*`. Chat flow: user query -> 4 tool call cards (collapsible) -> synthesized answer.

---

## Issue 5: Collapsible Chat History

**Problem:** The CopilotKit sidebar will accumulate long conversations — each query produces 4 tool call cards + synthesis. After 3-4 queries it becomes unscrollable.

**Fix:**

### Part A — Auto-collapse completed runs
When a new query starts (stage exits `idle`), auto-collapse all previous message groups. A "message group" is: one user message + its tool call cards + the synthesis response.

- **Collapsed:** One line — user query text + badge ("4 agents . 2.1s")
- **Expanded:** Full tool call cards + synthesis

### Part B — Click to switch frames
Clicking a collapsed run:
1. Expands it (collapses the currently expanded one)
2. Calls `selectRun()` from `useControlRoom` to swap the grid to that run's frames

The chat history *is* the run navigator. No separate RunHistory component needed.

### Implementation
Custom CopilotKit message renderer (`CollapsibleRun`) that groups messages by run ID and wraps each group in an accordion. CopilotKit supports custom renderers via message component overrides.

Current run is always expanded and pinned to bottom. Previous runs collapse upward. Max 20 runs retained (matching `useControlRoom`).

---

## Issue 6: Max Iterations 10 -> 4

**Problem:** Agents thrash for 10 iterations without converging (agent-3 in screenshot: 10 iters, peak PQI 0.31, 7 wasted vision calls). 5m49s wall clock, ~$0.80 API cost per query.

**Root cause:** `MAX_ITERATIONS = 10` in `ralph.ts:16` and `maxIterations: 10` in `orchestrator.ts:526`.

**Fix:**

### Part A — Change constants
- `ralph.ts:16`: `MAX_ITERATIONS = 4`
- `orchestrator.ts:526`: `maxIterations: 4`

### Part B — Keep convergence target
`CONVERGENCE_PQI = 0.72` stays as early-exit target. Failure to converge is not a problem — agent takes its best frame after 4 iterations (existing behavior).

With Issues 1 and 2 fixed (reliable formatting + clearer goals), agents should score higher within fewer iterations.

### Part C — Reduce stagnation threshold
`MAX_STAGNATION`: 3 -> 2. In a 4-iteration window, 3 stagnations means the agent never tries anything new.

### Cost impact
- Iterations: 40 max -> 16 max (4 agents x 4 iters)
- Wall clock: ~5m -> ~90s-2m
- API cost per query: ~$0.80 -> ~$0.32

---

## Files Changed Summary

| File | Change | Issues |
|------|--------|--------|
| `server/format-numbers.ts` | NEW — `shortFigure()` + `injectFormatters()` | #1 |
| `server/agent-runner.ts` | Call `injectFormatters()` in `renderEChartsConfig()` | #1 |
| `server/orchestrator.ts` | Add dimension partitioner between RANK and ASSIGN; update `maxIterations` to 4 | #2, #6 |
| `server/ranker.ts` | Add `dimensionId` to `VizScore`; hard constraint in selection loop | #2 |
| `server/types.ts` | Add `dimensionId` to `VizScore`; add dimension-related types | #2 |
| `server/ralph.ts` | Change `MAX_ITERATIONS` to 4, `MAX_STAGNATION` to 2; switch emit from `TEXT_MESSAGE` to `TOOL_CALL` events | #4, #6 |
| `server/agent.ts` | Add `emitToolStart/Content/End` helpers to emitter | #4 |
| `src/App.tsx` | Remove AgentNarrative import/render; simplify layout | #3 |
| `src/components/AgentNarrative.tsx` | DELETE | #3 |
| `src/components/CollapsibleRun.tsx` | NEW — accordion wrapper for message groups | #5 |
| `src/hooks/useControlRoom.ts` | Wire `selectRun` to collapsed run clicks | #5 |

---

## Dependency Order

```
Issue 6 (constants) — no dependencies, do first
Issue 1 (formatting) — no dependencies, parallel with 6
Issue 2 (dimensions) — no dependencies, parallel with 6
Issue 3 (delete narrative) — do before 5
Issue 4 (tool calls) — do before 5
Issue 5 (collapsible) — depends on 3 and 4
```
