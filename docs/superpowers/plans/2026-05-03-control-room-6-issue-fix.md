# Control Room 6-Issue Fix — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix 6 production issues: short figures, unique chart dimensions, single chat interface, tool-call iteration display, collapsible history, and max-iterations reduction.

**Architecture:** Surgical fixes at each root cause. No structural rewrites. Number formatting is a universal post-processor. Dimension partitioning is a new orchestrator stage. Chat unification deletes the redundant AgentNarrative component. Tool calls use AG-UI's native TOOL_CALL events. Collapsible history wraps CopilotKit message groups.

**Tech Stack:** TypeScript, ECharts, AG-UI (core/encoder), CopilotKit (react-core/react-ui), React 19, Vitest

**Spec:** `docs/superpowers/specs/2026-05-03-control-room-6-issue-fix-design.md`

**Project root:** `/Users/pluto/Documents/hackathon-prep/control-room/`

---

## File Structure

```
server/
├── format-numbers.ts          # NEW — shortFigure() + injectFormatters()
├── dimension-partitioner.ts   # NEW — entity×category grid, top-4 selection
├── agent-runner.ts            # MODIFY — call injectFormatters() in renderEChartsConfig()
├── agent.ts                   # MODIFY — add emitTool* helpers to createEmitter()
├── orchestrator.ts            # MODIFY — wire dimension partitioner; maxIterations 4
├── ranker.ts                  # MODIFY — add dimensionId, hard constraint
├── ralph.ts                   # MODIFY — MAX_ITERATIONS 4, MAX_STAGNATION 2, tool-call emit
├── types.ts                   # MODIFY — add dimensionId to VizScore, Dimension type
src/
├── App.tsx                    # MODIFY — remove AgentNarrative
├── App.css                    # MODIFY — remove .agent-narrative styles, add .collapsible-run
├── components/
│   ├── AgentNarrative.tsx     # DELETE
│   └── CollapsibleRun.tsx     # NEW — accordion wrapper for message groups
├── hooks/
│   └── useControlRoom.ts      # MODIFY — expose runId tracking for CollapsibleRun
tests/
├── format-numbers.test.ts     # NEW
├── dimension-partitioner.test.ts # NEW
├── ranker.test.ts             # MODIFY — add dimensionId tests
```

---

## Task Summary

| # | Task | Issue | Files |
|---|------|-------|-------|
| 1 | Short figure formatter | #1 | format-numbers.ts, format-numbers.test.ts |
| 2 | Wire formatter into render | #1 | agent-runner.ts |
| 3 | Max iterations + stagnation | #6 | ralph.ts, orchestrator.ts |
| 4 | Dimension type + VizScore update | #2 | types.ts |
| 5 | Dimension partitioner | #2 | dimension-partitioner.ts, dimension-partitioner.test.ts |
| 6 | Ranker hard constraint | #2 | ranker.ts, ranker.test.ts |
| 7 | Wire partitioner into orchestrator | #2 | orchestrator.ts |
| 8 | Tool-call emit helpers | #4 | agent.ts |
| 9 | Ralph tool-call protocol | #4 | ralph.ts |
| 10 | Delete AgentNarrative | #3 | App.tsx, App.css, AgentNarrative.tsx |
| 11 | CollapsibleRun component | #5 | CollapsibleRun.tsx, App.tsx, App.css |
| 12 | Smoke test | all | manual verification |

---

### Task 1: Short Figure Formatter

**Files:**
- Create: `server/format-numbers.ts`
- Create: `tests/format-numbers.test.ts`

- [ ] **Step 1: Write the failing tests**

```ts
// tests/format-numbers.test.ts
import { describe, it, expect } from 'vitest';
import { shortFigure, injectFormatters } from '../server/format-numbers.js';

describe('shortFigure', () => {
  it('formats billions', () => {
    expect(shortFigure(2_758_615_000)).toBe('2.8B');
    expect(shortFigure(1_000_000_000)).toBe('1B');
  });

  it('formats millions', () => {
    expect(shortFigure(2_758_615)).toBe('2.8M');
    expect(shortFigure(12_400_000)).toBe('12.4M');
  });

  it('formats thousands', () => {
    expect(shortFigure(54_749)).toBe('54.7K');
    expect(shortFigure(1_000)).toBe('1K');
  });

  it('passes through small numbers', () => {
    expect(shortFigure(42.567)).toBe('42.57');
    expect(shortFigure(0)).toBe('0');
  });

  it('handles negative numbers', () => {
    expect(shortFigure(-3_200_000)).toBe('-3.2M');
  });
});

describe('injectFormatters', () => {
  it('injects yAxis formatter for value axes', () => {
    const option = {
      yAxis: { type: 'value' },
      series: [{ type: 'line', data: [1000000, 2000000] }],
    };
    const result = injectFormatters(option);
    expect(result.yAxis.axisLabel.formatter).toBeDefined();
    expect(result.yAxis.axisLabel.formatter(2758615)).toBe('2.8M');
  });

  it('skips category axes', () => {
    const option = {
      xAxis: { type: 'category', data: ['Jan', 'Feb'] },
      yAxis: { type: 'value' },
      series: [{ type: 'bar', data: [100, 200] }],
    };
    const result = injectFormatters(option);
    expect(result.xAxis.axisLabel?.formatter).toBeUndefined();
  });

  it('injects tooltip valueFormatter', () => {
    const option = {
      tooltip: { trigger: 'axis' },
      yAxis: { type: 'value' },
      series: [{ type: 'line', data: [1000000] }],
    };
    const result = injectFormatters(option);
    expect(result.tooltip.valueFormatter).toBeDefined();
    expect(result.tooltip.valueFormatter(54749)).toBe('54.7K');
  });

  it('injects series label formatter when label.show is true', () => {
    const option = {
      series: [{ type: 'bar', data: [1000000], label: { show: true } }],
    };
    const result = injectFormatters(option);
    expect(result.series[0].label.formatter).toBeDefined();
  });

  it('handles array axes', () => {
    const option = {
      yAxis: [{ type: 'value' }, { type: 'value' }],
      series: [{ type: 'line', data: [1000] }],
    };
    const result = injectFormatters(option);
    expect(result.yAxis[0].axisLabel.formatter).toBeDefined();
    expect(result.yAxis[1].axisLabel.formatter).toBeDefined();
  });

  it('preserves existing option properties', () => {
    const option = {
      title: { text: 'Test' },
      yAxis: { type: 'value', name: 'Revenue' },
      series: [{ type: 'line', data: [1000] }],
    };
    const result = injectFormatters(option);
    expect(result.title.text).toBe('Test');
    expect(result.yAxis.name).toBe('Revenue');
  });

  it('handles gauge detail formatter', () => {
    const option = {
      series: [{ type: 'gauge', data: [{ value: 2100000000 }], detail: {} }],
    };
    const result = injectFormatters(option);
    expect(result.series[0].detail.formatter).toBeDefined();
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/format-numbers.test.ts`
Expected: FAIL — module not found

- [ ] **Step 3: Implement format-numbers.ts**

```ts
// server/format-numbers.ts

export function shortFigure(n: number): string {
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';

  if (abs >= 1e9) return `${sign}${Math.round(abs / 1e8) / 10}B`;
  if (abs >= 1e6) return `${sign}${Math.round(abs / 1e5) / 10}M`;
  if (abs >= 1e3) return `${sign}${Math.round(abs / 1e2) / 10}K`;
  if (abs === 0) return '0';
  return `${sign}${Math.round(abs * 100) / 100}`;
}

function injectAxisFormatter(axis: any): void {
  if (!axis) return;
  const axes = Array.isArray(axis) ? axis : [axis];
  for (const ax of axes) {
    if (ax.type === 'value' || ax.type === 'log') {
      ax.axisLabel = ax.axisLabel ?? {};
      ax.axisLabel.formatter = (v: number) => shortFigure(v);
    }
  }
}

export function injectFormatters(option: any): any {
  if (!option || typeof option !== 'object') return option;

  injectAxisFormatter(option.xAxis);
  injectAxisFormatter(option.yAxis);

  if (option.tooltip) {
    option.tooltip.valueFormatter = (v: number) =>
      typeof v === 'number' ? shortFigure(v) : v;
  }

  if (Array.isArray(option.series)) {
    for (const s of option.series) {
      if (!s) continue;

      if (s.label?.show) {
        s.label.formatter = (params: any) => {
          const val = params?.value ?? params?.data?.value ?? params?.data;
          return typeof val === 'number' ? shortFigure(val) : val;
        };
      }

      if (s.type === 'gauge' && s.detail) {
        s.detail.formatter = (v: number) => shortFigure(v);
      }
    }
  }

  return option;
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/format-numbers.test.ts`
Expected: all PASS

- [ ] **Step 5: Commit**

```bash
git add server/format-numbers.ts tests/format-numbers.test.ts
git commit -m "feat: add universal short-figure formatter for charts (issue 1)"
```

---

### Task 2: Wire Formatter into Render Pipeline

**Files:**
- Modify: `server/agent-runner.ts:50-83` (renderEChartsConfig function)

- [ ] **Step 1: Add import to agent-runner.ts**

At the top of `server/agent-runner.ts`, after the existing imports (line 7), add:

```ts
import { injectFormatters } from './format-numbers.js';
```

- [ ] **Step 2: Call injectFormatters before rendering**

In the `renderEChartsConfig` function, apply the formatter before passing to the browser. Replace lines 50-83:

```ts
export async function renderEChartsConfig(
  conn: AgentConnection,
  echartsOption: object,
): Promise<void> {
  const formatted = injectFormatters(JSON.parse(JSON.stringify(echartsOption)));

  await conn.page.evaluate((option: object) => {
    const echarts = (window as unknown as Record<string, unknown>)['echarts'] as {
      getInstanceByDom: (el: Element | null) => {
        setOption: (opt: object, opts: object) => void;
        dispose: () => void;
      } | null;
      init: (el: Element | null, theme?: string) => {
        setOption: (opt: object, opts: object) => void;
      };
    };

    const chartEl = document.getElementById('chart');
    let instance = echarts.getInstanceByDom(chartEl);

    if (instance) {
      try {
        instance.setOption(option, { notMerge: true });
        return;
      } catch {
        instance.dispose();
        instance = null;
      }
    }

    const fresh = echarts.init(chartEl, 'dark');
    fresh.setOption(option, { notMerge: true });
  }, formatted);

  await new Promise<void>((resolve) => setTimeout(resolve, 150));
}
```

- [ ] **Step 3: Run existing tests**

Run: `npx vitest run`
Expected: all existing tests still PASS

- [ ] **Step 4: Commit**

```bash
git add server/agent-runner.ts
git commit -m "feat: wire short-figure formatter into render pipeline (issue 1)"
```

---

### Task 3: Max Iterations + Stagnation Threshold

**Files:**
- Modify: `server/ralph.ts:16,20`
- Modify: `server/orchestrator.ts:526`

- [ ] **Step 1: Update ralph.ts constants**

In `server/ralph.ts`, change lines 16 and 20:

```ts
const MAX_ITERATIONS = 4;
```

```ts
const MAX_STAGNATION = 2;
```

- [ ] **Step 2: Update orchestrator.ts agent status**

In `server/orchestrator.ts`, line 526, change the `maxIterations` value in the `state.agents` mapping:

```ts
    maxIterations: 4,
```

- [ ] **Step 3: Run tests**

Run: `npx vitest run`
Expected: all PASS

- [ ] **Step 4: Commit**

```bash
git add server/ralph.ts server/orchestrator.ts
git commit -m "feat: reduce max iterations 10->4, stagnation 3->2 (issue 6)"
```

---

### Task 4: Dimension Type + VizScore Update

**Files:**
- Modify: `server/types.ts`

- [ ] **Step 1: Add Dimension interface**

After the `VizScore` interface (line 46) in `server/types.ts`, add:

```ts
export interface Dimension {
  entity: string;
  category: string;
  id: string;
  goal: string;
}
```

- [ ] **Step 2: Add dimensionId to VizScore**

Update the `VizScore` interface to include `dimensionId`:

```ts
export interface VizScore {
  vizType: VizType;
  relevance: number;
  fit: number;
  diversity: number;
  total: number;
  dimensionId?: string;
}
```

- [ ] **Step 3: Run tests**

Run: `npx vitest run`
Expected: all PASS (additive change, no breaks)

- [ ] **Step 4: Commit**

```bash
git add server/types.ts
git commit -m "feat: add Dimension type and dimensionId to VizScore (issue 2)"
```

---

### Task 5: Dimension Partitioner

**Files:**
- Create: `server/dimension-partitioner.ts`
- Create: `tests/dimension-partitioner.test.ts`

- [ ] **Step 1: Write the failing tests**

```ts
// tests/dimension-partitioner.test.ts
import { describe, it, expect } from 'vitest';
import { buildDimensions, assignDimensions } from '../server/dimension-partitioner.js';
import type { ParsedQuery, VizScore } from '../server/types.js';
import { getVizById } from '../server/viz-catalog.js';

const lineChart = getVizById('line')!;
const barChart = getVizById('bar')!;
const gauge = getVizById('gauge')!;
const pie = getVizById('pie')!;

describe('buildDimensions', () => {
  it('crosses multiple entities with categories', () => {
    const query: ParsedQuery = {
      intents: ['trend', 'performance'],
      entities: ['revenue', 'churn'],
      rawQuery: 'revenue and churn',
    };
    const dims = buildDimensions(query);
    expect(dims.length).toBeGreaterThanOrEqual(4);

    const ids = dims.map(d => d.id);
    expect(ids).toContain('revenue:trends');
    expect(ids).toContain('churn:trends');
    expect(ids).toContain('revenue:gauge');
    expect(ids).toContain('churn:gauge');
  });

  it('creates cross-entity dimensions', () => {
    const query: ParsedQuery = {
      intents: ['comparison'],
      entities: ['revenue', 'churn'],
      rawQuery: 'compare revenue and churn',
    };
    const dims = buildDimensions(query);
    const crossDims = dims.filter(d => d.entity.includes(' vs '));
    expect(crossDims.length).toBeGreaterThan(0);
  });

  it('uses category spread for single-entity queries', () => {
    const query: ParsedQuery = {
      intents: ['performance'],
      entities: ['revenue'],
      rawQuery: 'show me revenue',
    };
    const dims = buildDimensions(query);
    const categories = new Set(dims.map(d => d.category));
    expect(categories.size).toBeGreaterThanOrEqual(3);
  });
});

describe('assignDimensions', () => {
  it('assigns unique dimensions to each ranked viz', () => {
    const query: ParsedQuery = {
      intents: ['trend', 'performance'],
      entities: ['revenue', 'churn'],
      rawQuery: 'revenue and churn',
    };
    const ranked: VizScore[] = [
      { vizType: lineChart, relevance: 0.9, fit: 0.8, diversity: 1, total: 0.85 },
      { vizType: barChart, relevance: 0.8, fit: 0.7, diversity: 0.8, total: 0.75 },
      { vizType: gauge, relevance: 0.6, fit: 0.9, diversity: 1, total: 0.7 },
      { vizType: pie, relevance: 0.5, fit: 0.6, diversity: 1, total: 0.55 },
    ];

    const result = assignDimensions(ranked, query);

    const assignedIds = result.map(r => r.dimensionId);
    const uniqueIds = new Set(assignedIds);
    expect(uniqueIds.size).toBe(4);
  });

  it('populates goals with dimension-specific text', () => {
    const query: ParsedQuery = {
      intents: ['trend'],
      entities: ['revenue'],
      rawQuery: 'show me revenue',
    };
    const ranked: VizScore[] = [
      { vizType: lineChart, relevance: 0.9, fit: 0.8, diversity: 1, total: 0.85 },
      { vizType: barChart, relevance: 0.8, fit: 0.7, diversity: 0.8, total: 0.75 },
    ];

    const result = assignDimensions(ranked, query);
    expect(result[0].dimensionId).toBeDefined();
    expect(result[0].dimensionId).not.toBe(result[1].dimensionId);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/dimension-partitioner.test.ts`
Expected: FAIL — module not found

- [ ] **Step 3: Implement dimension-partitioner.ts**

```ts
// server/dimension-partitioner.ts
import type { ParsedQuery, VizScore, Dimension } from './types.js';

const CATEGORY_GOALS: Record<string, (entity: string) => string> = {
  trends: (e) => `Show ${e} trend over time`,
  comparison: (e) => `Compare ${e} across segments or categories`,
  composition: (e) => `Break down ${e} by component or category`,
  gauge: (e) => `Show current ${e} as a KPI`,
  distribution: (e) => `Show the distribution or spread of ${e}`,
  flow: (e) => `Show ${e} flow between stages`,
  relationship: (e) => `Show correlation or relationship of ${e} with other metrics`,
  heatmap: (e) => `Show ${e} intensity across two dimensions`,
};

const DEFAULT_CATEGORIES = ['trends', 'comparison', 'composition', 'gauge'];

export function buildDimensions(query: ParsedQuery): Dimension[] {
  const { entities, intents } = query;
  const dims: Dimension[] = [];

  const relevantCategories = intents.length > 0
    ? [...new Set(intents.flatMap(i => intentToCategories(i)))]
    : DEFAULT_CATEGORIES;

  const paddedCategories = relevantCategories.length < 4
    ? [...relevantCategories, ...DEFAULT_CATEGORIES.filter(c => !relevantCategories.includes(c))]
    : relevantCategories;

  if (entities.length === 0) {
    for (const cat of paddedCategories.slice(0, 6)) {
      const goalFn = CATEGORY_GOALS[cat] ?? ((e: string) => `Analyze ${e}`);
      dims.push({ entity: 'metrics', category: cat, id: `metrics:${cat}`, goal: goalFn('key metrics') });
    }
    return dims;
  }

  for (const entity of entities) {
    for (const cat of paddedCategories.slice(0, 4)) {
      const goalFn = CATEGORY_GOALS[cat] ?? ((e: string) => `Analyze ${e}`);
      dims.push({ entity, category: cat, id: `${entity}:${cat}`, goal: goalFn(entity) });
    }
  }

  if (entities.length >= 2) {
    const crossEntity = `${entities[0]} vs ${entities[1]}`;
    dims.push({
      entity: crossEntity,
      category: 'comparison',
      id: `${crossEntity}:comparison`,
      goal: `Compare ${entities[0]} against ${entities[1]}`,
    });
  }

  return dims;
}

function intentToCategories(intent: string): string[] {
  const map: Record<string, string[]> = {
    trend: ['trends', 'gauge'],
    comparison: ['comparison', 'composition'],
    distribution: ['distribution', 'heatmap'],
    composition: ['composition', 'trends'],
    relationship: ['relationship', 'distribution'],
    risk: ['gauge', 'distribution'],
    flow: ['flow', 'composition'],
    performance: ['gauge', 'trends', 'comparison'],
    geographic: ['geographic', 'comparison'],
  };
  return map[intent] ?? ['trends'];
}

function vizCategoryMatch(vizCategory: string, dimCategory: string): boolean {
  if (vizCategory === dimCategory) return true;
  const aliases: Record<string, string[]> = {
    kpi: ['gauge'],
    ranking: ['comparison'],
    statistical: ['distribution'],
    specialty: ['trends'],
  };
  return aliases[vizCategory]?.includes(dimCategory) ?? false;
}

export function assignDimensions(ranked: VizScore[], query: ParsedQuery): (VizScore & { dimensionId: string; dimensionGoal: string })[] {
  const dims = buildDimensions(query);
  const usedDimIds = new Set<string>();
  const result: (VizScore & { dimensionId: string; dimensionGoal: string })[] = [];

  for (const vs of ranked) {
    let bestDim: Dimension | null = null;
    let bestScore = -1;

    for (const dim of dims) {
      if (usedDimIds.has(dim.id)) continue;

      let score = 0;
      if (vizCategoryMatch(vs.vizType.category, dim.category)) score += 1.0;
      else score += 0.2;

      const entityInQuery = query.entities.includes(dim.entity);
      if (entityInQuery) score += 0.5;

      if (score > bestScore) {
        bestScore = score;
        bestDim = dim;
      }
    }

    if (!bestDim) {
      const fallbackId = `fallback-${result.length}`;
      bestDim = { entity: query.entities[0] ?? 'metrics', category: vs.vizType.category, id: fallbackId, goal: `Analyze using ${vs.vizType.name}` };
    }

    usedDimIds.add(bestDim.id);
    result.push({
      ...vs,
      dimensionId: bestDim.id,
      dimensionGoal: bestDim.goal,
    });
  }

  return result;
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/dimension-partitioner.test.ts`
Expected: all PASS

- [ ] **Step 5: Commit**

```bash
git add server/dimension-partitioner.ts tests/dimension-partitioner.test.ts
git commit -m "feat: add dimension partitioner for unique chart assignments (issue 2)"
```

---

### Task 6: Ranker Hard Constraint

**Files:**
- Modify: `server/ranker.ts:311-344`
- Modify: `tests/ranker.test.ts`

- [ ] **Step 1: Add test for dimensionId hard constraint**

Append to `tests/ranker.test.ts`:

```ts
describe('rankVizTypes dimensionId', () => {
  it('assigns dimensionId to each result', () => {
    const query: ParsedQuery = {
      intents: ['trend', 'performance'],
      entities: ['revenue', 'churn'],
      rawQuery: 'revenue and churn trends',
    };
    const result = rankVizTypes(query, richProfile, undefined, 4);
    for (const vs of result) {
      expect(vs.dimensionId).toBeDefined();
      expect(vs.dimensionId!.length).toBeGreaterThan(0);
    }
  });

  it('never selects two viz with the same dimensionId', () => {
    const query: ParsedQuery = {
      intents: ['trend'],
      entities: ['revenue'],
      rawQuery: 'show me revenue trends',
    };
    const result = rankVizTypes(query, richProfile, undefined, 4);
    const ids = result.map(r => r.dimensionId);
    const unique = new Set(ids);
    expect(unique.size).toBe(ids.length);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/ranker.test.ts`
Expected: FAIL — dimensionId is undefined

- [ ] **Step 3: Update ranker.ts to integrate dimension assignment**

Add import at top of `server/ranker.ts`:

```ts
import { assignDimensions } from './dimension-partitioner.js';
```

Then replace the end of the `rankVizTypes` function (the `return selected` at line 346) with dimension assignment:

```ts
  return assignDimensions(selected, query);
```

- [ ] **Step 4: Run tests**

Run: `npx vitest run tests/ranker.test.ts`
Expected: all PASS

- [ ] **Step 5: Commit**

```bash
git add server/ranker.ts tests/ranker.test.ts
git commit -m "feat: integrate dimension assignment into ranker (issue 2)"
```

---

### Task 7: Wire Partitioner into Orchestrator

**Files:**
- Modify: `server/orchestrator.ts:502-519` (ASSIGN stage)

- [ ] **Step 1: Update agent spec goals with dimension info**

In `server/orchestrator.ts`, update the ASSIGN stage (lines 502-519). The `ranked` array now includes `dimensionId` and `dimensionGoal` from the ranker. Update the `specs` mapping to use them:

Replace lines 502-519:

```ts
  const specs: AgentSpec[] = ranked.map((r, i) => {
    const table = selectTableForViz(r.vizType, profile);
    let dataSlice = getDataSlice(company.id, table) as unknown as Record<string, unknown>;

    if (table === 'geo_metrics' && r.vizType.echartsType !== 'bar' && (r.vizType.id === 'bubble-map' || r.vizType.id === 'flow-map')) {
      dataSlice = transformGeoForMap(dataSlice as unknown as Array<Record<string, unknown>>);
    }

    const dimGoal = (r as any).dimensionGoal as string | undefined;
    const dimId = r.dimensionId;

    return {
      agentId: `agent-${i}`,
      vizType: r.vizType,
      dataSlice,
      goals: [
        dimGoal ?? `Answer: ${query}`,
        `Visualize using ${r.vizType.name}`,
        dimId ? `Dimension: ${dimId}` : '',
      ].filter(Boolean),
      designTokens: DESIGN_TOKENS_CSS,
      query: parsed,
      companySlug,
    };
  });
```

- [ ] **Step 2: Update the emitText for ranked viz to include dimensionId**

Replace the rank stage emitText (around line 493-496):

```ts
  emitText(
    emit,
    `Ranked visualizations:\n${ranked.map((r, i) => `${i + 1}. ${r.vizType.name} [${r.dimensionId ?? '?'}] (score: ${r.total.toFixed(2)})`).join('\n')}`,
  );
```

- [ ] **Step 3: Run tests**

Run: `npx vitest run`
Expected: all PASS

- [ ] **Step 4: Commit**

```bash
git add server/orchestrator.ts
git commit -m "feat: wire dimension partitioner into orchestrator assign stage (issue 2)"
```

---

### Task 8: Tool-Call Emit Helpers

**Files:**
- Modify: `server/agent.ts`

- [ ] **Step 1: Add tool-call helper functions**

In `server/agent.ts`, add the following export after the `createEmitter` function (after line 20):

```ts
export interface ToolEmitters {
  emitToolStart: (toolCallId: string, toolName: string) => void;
  emitToolArgs: (toolCallId: string, args: Record<string, unknown>) => void;
  emitToolChunk: (toolCallId: string, delta: string) => void;
  emitToolEnd: (toolCallId: string) => void;
  emitToolResult: (toolCallId: string, messageId: string, content: string) => void;
}

export function createToolEmitters(emit: EmitFn): ToolEmitters {
  return {
    emitToolStart(toolCallId, toolName) {
      emit({ type: 'TOOL_CALL_START', toolCallId, toolCallName: toolName });
    },
    emitToolArgs(toolCallId, args) {
      emit({ type: 'TOOL_CALL_ARGS', toolCallId, delta: JSON.stringify(args) });
    },
    emitToolChunk(toolCallId, delta) {
      emit({ type: 'TOOL_CALL_CHUNK', toolCallId, delta });
    },
    emitToolEnd(toolCallId) {
      emit({ type: 'TOOL_CALL_END', toolCallId });
    },
    emitToolResult(toolCallId, messageId, content) {
      emit({ type: 'TOOL_CALL_RESULT', toolCallId, messageId, content, role: 'tool' });
    },
  };
}
```

- [ ] **Step 2: Add EmitFn import if not present**

Ensure `EmitFn` is imported from `./types.js` (it already is on line 5).

- [ ] **Step 3: Run tests**

Run: `npx vitest run`
Expected: all PASS

- [ ] **Step 4: Commit**

```bash
git add server/agent.ts
git commit -m "feat: add AG-UI tool-call emit helpers (issue 4)"
```

---

### Task 9: Ralph Tool-Call Protocol

**Files:**
- Modify: `server/ralph.ts`

- [ ] **Step 1: Update imports and function signature**

In `server/ralph.ts`, add the import for tool emitters:

```ts
import type { ToolEmitters } from './agent.js';
```

Update the `runRalphLoop` function signature to accept `toolEmitters`:

```ts
export async function runRalphLoop(
  spec: AgentSpec,
  frameStore: FrameStore,
  emit: EmitFn,
  generateConfig: (spec: AgentSpec, fixes?: string[], previousConfig?: object) => Promise<{ config: object; typeCompliant: boolean }>,
  updateAgentState: AgentStateUpdater,
  pushFrame: FramePusher,
  toolEmitters?: ToolEmitters,
): Promise<Frame> {
```

- [ ] **Step 2: Emit TOOL_CALL_START at the beginning of the loop**

After `const conn = await connectAgent(agentId);` and before the `try` block, add nothing. Inside the `try` block, right after `await initAgentPage(...)` (line 47), add:

```ts
    if (toolEmitters) {
      const dimId = spec.goals.find(g => g.startsWith('Dimension:'))?.replace('Dimension: ', '') ?? '';
      toolEmitters.emitToolStart(agentId, 'build-panel');
      toolEmitters.emitToolArgs(agentId, { vizType: spec.vizType.name, dimension: dimId });
    }
```

- [ ] **Step 3: Replace emitMessage calls with tool chunks**

Replace the `emitMessage` helper at the bottom of ralph.ts (lines 216-221) with a version that routes through tool emitters when available:

```ts
function emitMessage(emit: EmitFn, text: string, toolEmitters?: ToolEmitters, agentId?: string): void {
  if (toolEmitters && agentId) {
    toolEmitters.emitToolChunk(agentId, text + '\n');
    return;
  }
  const messageId = uuid();
  emit({ type: 'TEXT_MESSAGE_START', messageId, role: 'assistant' });
  emit({ type: 'TEXT_MESSAGE_CONTENT', messageId, delta: text });
  emit({ type: 'TEXT_MESSAGE_END', messageId });
}
```

Then update all `emitMessage(emit, ...)` calls inside `runRalphLoop` to pass `toolEmitters` and `agentId`:

Replace every instance of `emitMessage(emit,` with `emitMessage(emit,` followed by `, toolEmitters, agentId` before the closing `)`.

For example, line 64:
```ts
emitMessage(emit, `${agentId} iter ${iteration}: stagnation detected (hash ${hash} seen before, count=${stagnationCount}). Forcing redesign.`, toolEmitters, agentId);
```

Line 66:
```ts
emitMessage(emit, `${agentId}: max stagnation reached. Stopping early.`, toolEmitters, agentId);
```

Line 118:
```ts
emitMessage(emit, `${agentId} regression detected (DOM tier, PQI ${eval_.pqi.toFixed(2)} vs best ${best.eval.pqi.toFixed(2)}). Reverting to iteration ${best.iteration}.`, toolEmitters, agentId);
```

Line 172-175:
```ts
emitMessage(
  emit,
  `${agentId} iter ${iteration}: PQI=${eval_.pqi.toFixed(2)} [Q=${eval_.pillars.Q.toFixed(1)} D=${eval_.pillars.D.toFixed(1)} F=${eval_.pillars.F.toFixed(1)} I=${eval_.pillars.I.toFixed(1)} A=${eval_.pillars.A.toFixed(1)} P=${eval_.pillars.P.toFixed(1)}]${lastTypeCompliant ? '' : ' ⚠ TYPE MISMATCH'}`,
  toolEmitters, agentId,
);
```

Line 182:
```ts
emitMessage(emit, `${agentId} CONVERGED at iteration ${iteration} with PQI ${eval_.pqi.toFixed(2)}`, toolEmitters, agentId);
```

Line 191:
```ts
emitMessage(emit, `${agentId} regression detected (${eval_.pqi.toFixed(2)} vs best ${best.eval.pqi.toFixed(2)}). Reverting to iteration ${best.iteration}.`, toolEmitters, agentId);
```

Line 206:
```ts
emitMessage(emit, `${agentId} did not converge. Using best frame (iteration ${bestFrame.iteration}, PQI ${bestFrame.eval.pqi.toFixed(2)}).`, toolEmitters, agentId);
```

- [ ] **Step 4: Emit TOOL_CALL_END + RESULT in the finally/return block**

Before `return bestFrame;` (line 210), add:

```ts
    if (toolEmitters) {
      const status = converged ? 'converged' : 'best-effort';
      toolEmitters.emitToolEnd(agentId);
      toolEmitters.emitToolResult(agentId, uuid(), `${spec.vizType.name} ${status} at PQI ${bestFrame.eval.pqi.toFixed(2)} after ${bestFrame.iteration} iterations`);
    }
```

- [ ] **Step 5: Update orchestrator to pass toolEmitters**

In `server/orchestrator.ts`, add import:

```ts
import { createToolEmitters } from './agent.js';
```

In the BUILD stage (around line 560), create tool emitters and pass to runRalphLoop:

```ts
  const toolEmitters = createToolEmitters(emit);

  const results = await Promise.all(
    specs.map(spec =>
      runRalphLoop(spec, frameStore, emit, (s, fixes, prev) => generateEChartsConfig(s, fixes, prev), updateAgentState, pushFrame, toolEmitters)
        .catch(err => {
          emitText(emit, `${spec.agentId} failed: ${(err as Error).message}`);
          return null;
        })
    )
  );
```

- [ ] **Step 6: Run tests**

Run: `npx vitest run`
Expected: all PASS

- [ ] **Step 7: Commit**

```bash
git add server/ralph.ts server/orchestrator.ts
git commit -m "feat: emit agent iterations as AG-UI tool calls (issue 4)"
```

---

### Task 10: Delete AgentNarrative

**Files:**
- Modify: `src/App.tsx`
- Modify: `src/App.css`
- Delete: `src/components/AgentNarrative.tsx`

- [ ] **Step 1: Remove AgentNarrative from App.tsx**

In `src/App.tsx`, remove the import (line 7):

```ts
// DELETE this line:
import AgentNarrative from './components/AgentNarrative';
```

Remove the `AgentNarrative` JSX (lines 31-36):

```tsx
        {/* DELETE these lines: */}
        <AgentNarrative
          liveState={liveState}
          runs={runs}
          activeRunId={activeRunId}
          onSelectRun={selectRun}
        />
```

The `compositor-area` div should now only contain the header and the grid:

```tsx
      <div className="compositor-area">
        <div className="compositor-header">
          <CompanySelector
            value={state.company}
            onChange={setCompany}
          />
          {state.query && (
            <div className="query-display">
              {state.query}
            </div>
          )}
          <div className="stage-badge" data-stage={state.stage}>
            {state.stage}
          </div>
        </div>
        <CompositorGrid state={state} />
      </div>
```

- [ ] **Step 2: Remove AgentNarrative CSS**

In `src/App.css`, delete the entire "Agent Narrative (Chat Thread)" section — lines 139-253 (from `/* ── Agent Narrative` through the end of the `.stage-dot.active` block including the `@keyframes blink` that follows it).

Note: keep the `@keyframes blink` only if it's also used by `.iteration-dot` (line 458) — check first. If `.iteration-dot` uses it, keep the keyframes; just remove the `.agent-narrative`, `.conversation-pair`, `.msg`, `.stage-progress`, and `.stage-dot` rules.

- [ ] **Step 3: Delete AgentNarrative.tsx file**

```bash
rm src/components/AgentNarrative.tsx
```

- [ ] **Step 4: Verify the app compiles**

Run: `npx vite build`
Expected: build succeeds without errors

- [ ] **Step 5: Commit**

```bash
git add src/App.tsx src/App.css
git rm src/components/AgentNarrative.tsx
git commit -m "feat: remove AgentNarrative, unify chat in CopilotKit sidebar (issue 3)"
```

---

### Task 11: CollapsibleRun Component

**Files:**
- Create: `src/components/CollapsibleRun.tsx`
- Modify: `src/App.tsx`
- Modify: `src/App.css`
- Modify: `src/hooks/useControlRoom.ts`

- [ ] **Step 1: Add runId to ControlRoomState**

In `server/types.ts`, add `runId` to `ControlRoomState`:

```ts
export interface ControlRoomState {
  query: string;
  company: string;
  stage: 'idle' | 'parsing' | 'probing' | 'ranking' | 'assigning' | 'building' | 'composing' | 'verifying' | 'answering' | 'done';
  agents: AgentStatus[];
  frames: Record<string, WireFrame[]>;
  synthesis?: string;
  wallClockMs?: number;
  dqi?: DashboardDqi;
  verifyIssues?: VerifyIssue[];
  runId?: string;
}
```

In `server/orchestrator.ts`, set `runId` on the state object early in `runOrchestrator` (after line 452):

```ts
  state.runId = runId;
```

- [ ] **Step 2: Create CollapsibleRun component**

```tsx
// src/components/CollapsibleRun.tsx
import { useState } from 'react';
import type { RunSnapshot } from '../hooks/useControlRoom';

interface Props {
  run: RunSnapshot;
  isActive: boolean;
  onSelect: (id: string) => void;
}

function formatTime(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export default function CollapsibleRun({ run, isActive, onSelect }: Props) {
  const [expanded, setExpanded] = useState(false);

  function handleClick() {
    setExpanded(!expanded);
    onSelect(run.id);
  }

  return (
    <div
      className={`collapsible-run ${isActive ? 'active' : ''} ${expanded ? 'expanded' : ''}`}
      onClick={handleClick}
    >
      <div className="collapsible-run-header">
        <span className="collapsible-run-chevron">{expanded ? '\u25BC' : '\u25B6'}</span>
        <span className="collapsible-run-query">{run.query}</span>
        <span className="collapsible-run-badge">
          {run.agents.length} agents &middot; {formatTime(run.wallClockMs ?? 0)}
        </span>
      </div>
      {expanded && run.synthesis && (
        <div className="collapsible-run-body">
          {run.synthesis}
        </div>
      )}
    </div>
  );
}
```

- [ ] **Step 3: Add CollapsibleRun CSS**

Append to `src/App.css`:

```css
/* ── Collapsible Run (Chat History) ───────────────────────────── */
.collapsible-run {
  padding: 6px 10px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  border: 1px solid transparent;
  transition: border-color 0.15s ease, background 0.15s ease;
}

.collapsible-run:hover {
  background: rgba(86, 180, 233, 0.05);
  border-color: var(--border);
}

.collapsible-run.active {
  border-color: var(--blue);
  background: rgba(86, 180, 233, 0.08);
}

.collapsible-run-header {
  display: flex;
  align-items: center;
  gap: 6px;
}

.collapsible-run-chevron {
  font-size: 8px;
  color: var(--muted);
  flex-shrink: 0;
  width: 12px;
}

.collapsible-run-query {
  font-size: 12px;
  font-weight: 500;
  color: var(--text);
  flex: 1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.collapsible-run-badge {
  font-size: 10px;
  color: var(--muted);
  font-family: 'JetBrains Mono', 'Fira Code', monospace;
  white-space: nowrap;
  flex-shrink: 0;
}

.collapsible-run-body {
  margin-top: 6px;
  padding: 8px 10px 4px 18px;
  font-size: 12px;
  color: var(--muted);
  line-height: 1.5;
  border-top: 1px solid var(--border);
}
```

- [ ] **Step 4: Wire into App.tsx sidebar**

In `src/App.tsx`, add the import:

```ts
import CollapsibleRun from './components/CollapsibleRun';
```

Update the sidebar section to include run history above the CopilotSidebar. Replace the `sidebar-area` div:

```tsx
      <div className="sidebar-area">
        {runs.length > 0 && (
          <div className="sidebar-run-history">
            {runs.map(run => (
              <CollapsibleRun
                key={run.id}
                run={run}
                isActive={run.id === activeRunId}
                onSelect={selectRun}
              />
            ))}
          </div>
        )}
        <CopilotSidebar
          defaultOpen={true}
          clickOutsideToClose={false}
          hitEscapeToClose={false}
          labels={{
            title: 'Control Room',
            initial: 'Ask me to analyze a company. Example: "Show me revenue trends and churn for meridian-capital"',
          }}
          instructions={`You are the Control Room orchestrator. When the user asks about a company's data,
start the control_room agent to generate visualizations. The agent will probe the data,
rank visualization types, spin up panel agents, and build an interactive dashboard.
Current company: ${state.company || 'none selected'}.
Current stage: ${state.stage}.`}
        />
      </div>
```

Add CSS for the history container in `src/App.css`:

```css
.sidebar-run-history {
  flex: 0 0 auto;
  max-height: 200px;
  overflow-y: auto;
  padding: 8px;
  border-bottom: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
```

- [ ] **Step 5: Verify the app compiles and renders**

Run: `npx vite build`
Expected: build succeeds

- [ ] **Step 6: Commit**

```bash
git add src/components/CollapsibleRun.tsx src/App.tsx src/App.css src/hooks/useControlRoom.ts server/types.ts server/orchestrator.ts
git commit -m "feat: add collapsible run history in sidebar (issue 5)"
```

---

### Task 12: Smoke Test

**Files:** none (manual verification)

- [ ] **Step 1: Run all unit tests**

Run: `npx vitest run`
Expected: all PASS

- [ ] **Step 2: Start dev servers**

Run: `npm run dev` (in a separate terminal or background)

- [ ] **Step 3: Launch Chrome with debugging**

Run: `/Applications/Google\ Chrome.app/Contents/MacOS/Google\ Chrome --remote-debugging-port=9222 --no-first-run --no-default-browser-check --user-data-dir=.chrome-profile --window-size=2560,1440 about:blank &`

- [ ] **Step 4: Submit test query**

Open http://localhost:5173. In the CopilotKit sidebar, type: "what can you tell me about meridian capitals revenue and churn?"

Verify:
1. Charts show short figures (2.76M not 2,758,615)
2. Each of the 4 charts shows a unique dimension (no duplicate AUM charts)
3. No AgentNarrative below the grid — only the CopilotKit sidebar chat
4. Agent iterations appear as collapsible tool-call cards in the chat
5. Max 4 iterations per agent (check status bar: ≤16 total iterations)
6. After a second query, the first run collapses in sidebar history

- [ ] **Step 5: Final commit**

```bash
git add -A
git commit -m "test: verify all 6 issues fixed in smoke test"
```
