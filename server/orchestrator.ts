import { v4 as uuid } from 'uuid';
import Anthropic from '@anthropic-ai/sdk';
import type { ParsedQuery, AgentSpec, EmitFn, VizType, DataProfile, DashboardDqi, ControlRoomState, WireFrame, AgentStatus } from './types.js';
import { getCompanyBySlug, getDataProfile, getDataSlice } from './db.js';
import { rankVizTypes } from './ranker.js';
import { DESIGN_TOKENS_CSS } from './design-tokens.js';
import { runRalphLoop } from './ralph.js';
import { FrameStore } from './frame-store.js';
import { runVerifyStage } from './verify.js';
import { publishState } from './state-bus.js';

// ── Intent keywords for local parser ─────────────────────────────────────
const INTENT_PATTERNS: Record<string, RegExp> = {
  trend:        /\b(trend|growth|decline|over\s+time|change\s+over|trajectory)\b/i,
  comparison:   /\b(compar|versus|vs\.?|between|against|benchmark)\b/i,
  distribution: /\b(distribut|spread|histogram|frequency|density)\b/i,
  composition:  /\b(breakdown|composition|share|proportion|part[\s-]to[\s-]whole|makeup)\b/i,
  relationship: /\b(correlat|relationship|scatter|regression|association)\b/i,
  risk:         /\b(risk|anomal|outlier|threshold|deviation|alert)\b/i,
  flow:         /\b(funnel|conversion|flow|path|pipeline|stage)\b/i,
  performance:  /\b(performance|kpi|metric|score|target|goal|dashboard)\b/i,
  geographic:   /\b(region|geo|map|location|spatial|country|state|city)\b/i,
};

// Entity keywords to detect in queries
const ENTITY_KEYWORDS = [
  'revenue', 'churn', 'margin', 'profit', 'cost', 'sales', 'users',
  'customers', 'retention', 'growth', 'arpu', 'ltv', 'cac', 'mrr', 'arr',
  'engagement', 'conversion', 'traffic', 'sessions', 'bounce', 'nps',
  'headcount', 'turnover', 'salary', 'pipeline', 'deals', 'quota',
  'inventory', 'orders', 'shipments', 'returns', 'satisfaction',
];

// ── Claude client ───────────────────────────────────────────────────────
const anthropic = new Anthropic();

// ── Generate ECharts config via Claude ──────────────────────────────────
async function generateEChartsConfig(
  spec: AgentSpec,
  fixes?: string[],
  previousConfig?: object
): Promise<object> {
  const systemPrompt = `You are an expert ECharts configuration generator producing publication-quality dashboard panels for a dark-theme control room.

Generate a complete, valid ECharts option object as JSON.

MUST INCLUDE:
- title.text: Descriptive of the DATA insight, not the chart type (e.g. "Marketing Funnel: 172K Impressions → 489 Closes" not "Sankey Diagram")
- title.subtext: One-line contextual insight or key takeaway (e.g. "0.28% end-to-end conversion rate")
- title.textStyle: { color: "#f1f5f9", fontFamily: "'Inter', system-ui, sans-serif", fontSize: 16 }
- title.subtextStyle: { color: "#94a3b8", fontFamily: "'Inter', system-ui, sans-serif", fontSize: 12 }
- tooltip: { trigger: "item" or "axis", with formatter for readable values }
- grid: { left: 60, right: 40, top: 70, bottom: 40, containLabel: true } (for cartesian charts)
- emphasis: { focus: "adjacency" } for sankey, { focus: "self" } for radar, { itemStyle: { shadowBlur: 10 } } for bar
- series[].label with fontFamily: "'Inter', system-ui, sans-serif"

COLOR RULES:
- Okabe-Ito palette: ["#56b4e9", "#e69f00", "#009e73", "#d55e00", "#cc79a7", "#f0e442"]
- Text: #f1f5f9 (primary), #94a3b8 (muted/labels)
- Background: use theme default (do NOT set backgroundColor)
- Borders/gridlines: #334155, dashed for splitLines
- All axisLabel.color: "#94a3b8"

POLISH:
- Format large numbers: use K/M suffixes in tooltips and labels
- axisLabel.formatter for percentage or currency units
- axisTick.alignWithLabel: true for category axes
- barWidth: "45%" with borderRadius: [4, 4, 0, 0] for bar charts
- Sort bar chart data descending for readability
- symbolSize: 4-5 for scatter/radar
- lineStyle.width: 2 for line/radar series
- areaStyle.opacity: 0.12 for filled radar/area

CHART-SPECIFIC:
- Sankey: nodeAlign: "left", nodeGap: 12, nodeWidth: 20, lineStyle.color: "gradient"
- Radar: radar.radius: "60%", radar.axisName styling, splitArea with subtle alpha
- Gauge: startAngle: 200, endAngle: -20, progress.show: true, detail.fontSize: 32, color bands on axisLine
- Bar: visualMap for color gradient encoding, emphasis with shadow

IMPORTANT: Respond with ONLY valid JSON. No markdown code fences, no explanation.`;

  let userPrompt = `Generate an ECharts ${spec.vizType.echartsType} config for: "${spec.query.rawQuery}"

Viz type: ${spec.vizType.name} (${spec.vizType.whenToUse})
ECharts type: ${spec.vizType.echartsType}

Data slice (JSON):
${JSON.stringify(spec.dataSlice, null, 2).slice(0, 4000)}

Goals: ${spec.goals.join('; ')}`;

  if (previousConfig) {
    userPrompt += `\n\nPrevious config (needs improvement):\n${JSON.stringify(previousConfig, null, 2).slice(0, 2000)}`;
  }

  if (fixes && fixes.length > 0) {
    userPrompt += `\n\nRequired fixes:\n${fixes.map((f, i) => `${i + 1}. ${f}`).join('\n')}`;
  }

  userPrompt += `\n\nKey requirements:
1. Title must describe the DATA INSIGHT, not the chart type
2. Include a subtext with the key takeaway number
3. All text must use Inter font family
4. All labels must use muted color (#94a3b8)
5. Include emphasis interaction config
6. Format numbers with appropriate units

Respond with ONLY valid JSON for the ECharts option object.`;

  const response = await anthropic.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 4096,
    system: systemPrompt,
    messages: [{ role: 'user', content: userPrompt }],
  });

  // Parse response
  const text = response.content[0].type === 'text' ? response.content[0].text : '';
  try {
    // Strip potential markdown code fences
    const clean = text.replace(/```(?:json)?\n?/g, '').replace(/\n?```$/g, '').trim();
    return JSON.parse(clean);
  } catch {
    // Return a safe fallback config
    return {
      title: { text: spec.vizType.name },
      tooltip: { trigger: 'axis' },
      xAxis: { type: 'category', data: ['A', 'B', 'C'] },
      yAxis: { type: 'value' },
      series: [{ type: spec.vizType.echartsType, data: [10, 20, 30] }],
    };
  }
}

// ── Generate synthesis narrative via Claude ──────────────────────────────
async function generateSynthesis(
  query: string,
  companyName: string,
  specs: AgentSpec[],
  frameStore: FrameStore
): Promise<string> {
  const panelSummaries = specs.map(s => {
    const best = frameStore.getBestFrame(s.agentId);
    return `- ${s.vizType.name}: PQI ${best?.eval.pqi.toFixed(2) ?? 'N/A'}`;
  }).join('\n');

  const response = await anthropic.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 512,
    messages: [{
      role: 'user',
      content: `You are analyzing ${companyName}'s data. The user asked: "${query}"

Four visualizations were built:
${panelSummaries}

Write a concise 2-3 sentence synthesis answering the user's question based on what these visualizations would reveal. Be specific about insights, not about the charts themselves.`,
    }],
  });

  return response.content[0].type === 'text' ? response.content[0].text : 'Analysis complete.';
}

// ── Helper: emit a text message triplet ──────────────────────────────────
function emitText(emit: EmitFn, text: string): void {
  const messageId = uuid();
  emit({ type: 'TEXT_MESSAGE_START', messageId, role: 'assistant' });
  emit({ type: 'TEXT_MESSAGE_CONTENT', messageId, delta: text });
  emit({ type: 'TEXT_MESSAGE_END', messageId });
}

// ── Local query parser (no LLM call) ─────────────────────────────────────
function parseQueryLocal(query: string): ParsedQuery {
  const lower = query.toLowerCase();

  // Detect intents
  const intents: string[] = [];
  for (const [intent, pattern] of Object.entries(INTENT_PATTERNS)) {
    if (pattern.test(lower)) {
      intents.push(intent);
    }
  }
  // Default to performance if no intents detected
  if (intents.length === 0) {
    intents.push('performance');
  }

  // Detect entities: known keywords + capitalized words (proper nouns)
  const entities: string[] = [];
  for (const kw of ENTITY_KEYWORDS) {
    if (lower.includes(kw)) {
      entities.push(kw);
    }
  }
  // Extract capitalized words that could be proper nouns (2+ chars, not at sentence start)
  const properNouns = query.match(/(?<=\s)[A-Z][a-z]{2,}/g) ?? [];
  for (const noun of properNouns) {
    if (!entities.includes(noun.toLowerCase())) {
      entities.push(noun);
    }
  }

  return { intents, entities, rawQuery: query };
}

// ── Table selector ───────────────────────────────────────────────────────
function selectTableForViz(viz: VizType, profile: DataProfile): string {
  const available = new Set(profile.tables);

  // Map viz categories/types to preferred tables
  const categoryPrefs: Record<string, string[]> = {
    trends:       ['time_series'],
    comparison:   ['breakdowns', 'time_series'],
    distribution: ['distributions', 'time_series'],
    composition:  ['breakdowns', 'time_series'],
    flow:         ['flows', 'breakdowns'],
    relationship: ['distributions', 'time_series'],
    statistical:  ['distributions', 'time_series'],
    ranking:      ['breakdowns', 'time_series'],
    kpi:          ['time_series', 'breakdowns'],
    geographic:   ['geo_metrics', 'time_series'],
    specialty:    ['time_series', 'breakdowns'],
  };

  // Special overrides for specific viz types
  if (viz.id === 'heatmap' || viz.id === 'calendar-heatmap') {
    if (available.has('time_series')) return 'time_series';
    if (available.has('geo_metrics')) return 'geo_metrics';
  }
  if (viz.id === 'gauge' || viz.id === 'kpi-card') {
    if (available.has('time_series')) return 'time_series';
  }
  if (viz.id === 'choropleth' || viz.id === 'bubble-map') {
    if (available.has('geo_metrics')) return 'geo_metrics';
  }

  // Look up preferred tables by category
  const prefs = categoryPrefs[viz.category] ?? ['time_series'];
  for (const table of prefs) {
    if (available.has(table)) return table;
  }

  // Fallback: return any available table, preferring time_series
  if (available.has('time_series')) return 'time_series';
  return profile.tables[0] ?? 'time_series';
}

// ── Geo data transformer for choropleth/map viz types ────────────────
function transformGeoForMap(
  rows: Array<Record<string, unknown>>
): Record<string, unknown> {
  const regions: Record<string, Record<string, number>> = {};
  const metrics = new Set<string>();
  let latestPeriod = '';

  for (const row of rows) {
    const region = row['region'] as string;
    const metric = row['metric'] as string;
    const value = row['value'] as number;
    const period = row['period'] as string;

    if (!regions[region]) regions[region] = {};
    metrics.add(metric);

    if (period > latestPeriod) latestPeriod = period;
    if (period === latestPeriod || !regions[region][metric]) {
      regions[region][metric] = value;
    }
  }

  const primaryMetric = metrics.values().next().value as string;

  return {
    _format: 'geo_aggregated',
    regions: Object.entries(regions).map(([name, vals]) => ({
      name,
      value: vals[primaryMetric] ?? 0,
      metrics: vals,
    })),
    availableMetrics: [...metrics],
    period: latestPeriod,
  } as unknown as Record<string, unknown>;
}

// ── Main orchestrator pipeline ───────────────────────────────────────────
export async function runOrchestrator(
  query: string,
  companySlug: string,
  emit: EmitFn,
  threadId: string,
  runId: string,
): Promise<void> {
  const startTime = Date.now();

  // Shared mutable state — emitted as STATE_SNAPSHOT on every change
  const state: ControlRoomState = {
    query,
    company: companySlug,
    stage: 'parsing',
    agents: [],
    frames: {},
  };

  function emitSnapshot(): void {
    emit({ type: 'STATE_SNAPSHOT', snapshot: { ...state } });
    publishState({ ...state });
  }

  function toWireFrame(f: { iteration: number; echartsOption: object; eval: import('./types.js').PanelEval }): WireFrame {
    return { iteration: f.iteration, echartsOption: f.echartsOption, eval: f.eval };
  }

  emitSnapshot();

  // STAGE 1: PARSE
  emit({ type: 'STEP_STARTED', stepName: 'parse' });
  const parsed = parseQueryLocal(query);
  emitText(
    emit,
    `Analyzing your question: "${query}"...\nFound intents: ${parsed.intents.join(', ')}. Entities: ${parsed.entities.length > 0 ? parsed.entities.join(', ') : 'none detected'}.`,
  );
  emit({ type: 'STEP_FINISHED', stepName: 'parse' });

  // STAGE 2: PROBE
  state.stage = 'probing';
  emitSnapshot();
  emit({ type: 'STEP_STARTED', stepName: 'probe' });
  const company = getCompanyBySlug(companySlug);
  if (!company) throw new Error(`Unknown company: ${companySlug}`);
  const profile = getDataProfile(company.id);
  let probeText = `Probing ${company.name} data: ${profile.rows} rows across ${profile.tables.length} tables.`;
  if (profile.timeRange) {
    probeText += ` Time range: ${profile.timeRange.start} to ${profile.timeRange.end}.`;
  }
  emitText(emit, probeText);
  emit({ type: 'STEP_FINISHED', stepName: 'probe' });

  // STAGE 3: RANK
  state.stage = 'ranking';
  emitSnapshot();
  emit({ type: 'STEP_STARTED', stepName: 'rank' });
  const ranked = rankVizTypes(parsed, profile, undefined, 4);
  emitText(
    emit,
    `Ranked visualizations:\n${ranked.map((r, i) => `${i + 1}. ${r.vizType.name} (score: ${r.total.toFixed(2)})`).join('\n')}`,
  );
  emit({ type: 'STEP_FINISHED', stepName: 'rank' });

  // STAGE 4: ASSIGN
  state.stage = 'assigning';
  emit({ type: 'STEP_STARTED', stepName: 'assign' });
  const specs: AgentSpec[] = ranked.map((r, i) => {
    const table = selectTableForViz(r.vizType, profile);
    let dataSlice = getDataSlice(company.id, table) as unknown as Record<string, unknown>;

    if (table === 'geo_metrics' && (r.vizType.id === 'choropleth' || r.vizType.id === 'bubble-map')) {
      dataSlice = transformGeoForMap(dataSlice as unknown as Array<Record<string, unknown>>);
    }

    return {
      agentId: `agent-${i}`,
      vizType: r.vizType,
      dataSlice,
      goals: [`Answer: ${query}`, `Visualize using ${r.vizType.name}`],
      designTokens: DESIGN_TOKENS_CSS,
      query: parsed,
      companySlug,
    };
  });

  state.agents = specs.map((s) => ({
    agentId: s.agentId,
    vizType: s.vizType.name,
    status: 'waiting' as const,
    iteration: 0,
    maxIterations: 10,
  }));
  for (const s of specs) state.frames[s.agentId] = [];
  emitSnapshot();

  emitText(
    emit,
    `Assigned ${specs.length} agents:\n${specs.map((s) => `- ${s.agentId}: ${s.vizType.name}`).join('\n')}`,
  );
  emit({ type: 'STEP_FINISHED', stepName: 'assign' });

  // STAGE 5: BUILD — spawn 4 CDP agents in parallel
  state.stage = 'building';
  emitSnapshot();
  emit({ type: 'STEP_STARTED', stepName: 'build' });

  const frameStore = new FrameStore();

  // Callback for ralph loop to update shared state
  function updateAgentState(agentId: string, update: Partial<AgentStatus>): void {
    const idx = state.agents.findIndex(a => a.agentId === agentId);
    if (idx >= 0) {
      state.agents[idx] = { ...state.agents[idx], ...update };
    }
  }

  function pushFrame(agentId: string, frame: { iteration: number; echartsOption: object; eval: import('./types.js').PanelEval }): void {
    if (!state.frames[agentId]) state.frames[agentId] = [];
    state.frames[agentId].push(toWireFrame(frame));
    emitSnapshot();
  }

  emitText(emit, `Spawning 4 agents to build visualizations...`);

  const results = await Promise.all(
    specs.map(spec =>
      runRalphLoop(spec, frameStore, emit, (s, fixes, prev) => generateEChartsConfig(s, fixes, prev), updateAgentState, pushFrame)
        .catch(err => {
          emitText(emit, `${spec.agentId} failed: ${(err as Error).message}`);
          return null;
        })
    )
  );

  emit({ type: 'STEP_FINISHED', stepName: 'build' });

  // STAGE 6: COMPOSE
  state.stage = 'composing';
  for (const spec of specs) {
    const frames = frameStore.getFrames(spec.agentId);
    state.frames[spec.agentId] = frames.map(toWireFrame);
  }
  emitSnapshot();
  emit({ type: 'STEP_STARTED', stepName: 'compose' });
  emitText(emit, `All panels composed. ${results.filter(Boolean).length}/4 agents completed successfully.`);
  emit({ type: 'STEP_FINISHED', stepName: 'compose' });

  // STAGE 6.5: VERIFY
  state.stage = 'verifying';
  emitSnapshot();

  let dqi: DashboardDqi | undefined;
  try {
    dqi = await runVerifyStage(state.agents, frameStore, emit);
  } catch (err) {
    emitText(emit, `VERIFY stage failed: ${(err as Error).message}. Proceeding to answer.`);
    emit({ type: 'STEP_FINISHED', stepName: 'verify' });
  }

  // STAGE 7: ANSWER
  state.stage = 'answering';
  emitSnapshot();
  emit({ type: 'STEP_STARTED', stepName: 'answer' });

  const synthesis = await generateSynthesis(query, company.name, specs, frameStore);

  state.stage = 'done';
  state.wallClockMs = Date.now() - startTime;
  state.synthesis = synthesis;
  if (dqi) state.dqi = dqi;

  emitText(emit, synthesis);
  emitSnapshot();

  emit({ type: 'STEP_FINISHED', stepName: 'answer' });
}
