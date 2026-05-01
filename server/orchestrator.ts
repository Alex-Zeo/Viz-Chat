import { v4 as uuid } from 'uuid';
import Anthropic from '@anthropic-ai/sdk';
import type { ParsedQuery, AgentSpec, EmitFn, VizType, DataProfile } from './types.js';
import { getCompanyBySlug, getDataProfile, getDataSlice } from './db.js';
import { rankVizTypes } from './ranker.js';
import { DESIGN_TOKENS_CSS } from './design-tokens.js';
import { runRalphLoop } from './ralph.js';
import { FrameStore } from './frame-store.js';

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
  const systemPrompt = `You are an expert ECharts configuration generator. Generate a complete, valid ECharts option object as JSON.

Rules:
- Use the 'control-room' theme (already registered)
- Okabe-Ito palette is already set in the theme
- Include title, tooltip, xAxis/yAxis (where appropriate), and series
- Make it interactive: tooltips, hover effects, legend toggle
- Title should describe the data, not the chart type
- Axes must have name labels with units where appropriate
- Data must come from the provided data slice`;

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

  userPrompt += '\n\nRespond with ONLY valid JSON for the ECharts option object. No markdown, no explanation.';

  const response = await anthropic.messages.create({
    model: 'claude-sonnet-4-20250514',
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
    model: 'claude-sonnet-4-20250514',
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

// ── Main orchestrator pipeline ───────────────────────────────────────────
export async function runOrchestrator(
  query: string,
  companySlug: string,
  emit: EmitFn,
  threadId: string,
  runId: string,
): Promise<void> {
  const startTime = Date.now();

  // STAGE 1: PARSE
  emit({ type: 'STEP_STARTED', stepName: 'parse' });
  const parsed = parseQueryLocal(query);
  emitText(
    emit,
    `Analyzing your question: "${query}"...\nFound intents: ${parsed.intents.join(', ')}. Entities: ${parsed.entities.length > 0 ? parsed.entities.join(', ') : 'none detected'}.`,
  );
  emit({ type: 'STEP_FINISHED', stepName: 'parse' });

  // STAGE 2: PROBE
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
  emit({ type: 'STEP_STARTED', stepName: 'rank' });
  const ranked = rankVizTypes(parsed, profile, undefined, 4);
  emitText(
    emit,
    `Ranked visualizations:\n${ranked.map((r, i) => `${i + 1}. ${r.vizType.name} (score: ${r.total.toFixed(2)})`).join('\n')}`,
  );
  emit({ type: 'STEP_FINISHED', stepName: 'rank' });

  // STAGE 4: ASSIGN
  emit({ type: 'STEP_STARTED', stepName: 'assign' });
  const specs: AgentSpec[] = ranked.map((r, i) => ({
    agentId: `agent-${i}`,
    vizType: r.vizType,
    dataSlice: getDataSlice(
      company.id,
      selectTableForViz(r.vizType, profile),
    ) as unknown as Record<string, unknown>,
    goals: [`Answer: ${query}`, `Visualize using ${r.vizType.name}`],
    designTokens: DESIGN_TOKENS_CSS,
    query: parsed,
    companySlug,
  }));

  // Emit state delta with agent assignments
  emit({
    type: 'STATE_DELTA',
    delta: [
      {
        op: 'replace' as const,
        path: '/agents',
        value: specs.map((s) => ({
          agentId: s.agentId,
          vizType: s.vizType.name,
          status: 'waiting',
          iteration: 0,
          maxIterations: 10,
        })),
      },
    ],
  });

  emitText(
    emit,
    `Assigned ${specs.length} agents:\n${specs.map((s) => `- ${s.agentId}: ${s.vizType.name}`).join('\n')}`,
  );
  emit({ type: 'STEP_FINISHED', stepName: 'assign' });

  // STAGE 5: BUILD — spawn 4 CDP agents in parallel
  emit({ type: 'STEP_STARTED', stepName: 'build' });

  const frameStore = new FrameStore();

  emitText(emit, `Spawning 4 agents to build visualizations...`);

  // Run all 4 ralph loops in parallel
  const results = await Promise.all(
    specs.map(spec =>
      runRalphLoop(spec, frameStore, emit, (s, fixes, prev) => generateEChartsConfig(s, fixes, prev))
        .catch(err => {
          emitText(emit, `${spec.agentId} failed: ${(err as Error).message}`);
          return null;
        })
    )
  );

  emit({ type: 'STEP_FINISHED', stepName: 'build' });

  // STAGE 6: COMPOSE — assemble panels into compositor
  emit({ type: 'STEP_STARTED', stepName: 'compose' });

  // Emit frame data to frontend via STATE_DELTA events
  for (const spec of specs) {
    const frames = frameStore.getFrames(spec.agentId);
    const bestFrame = frameStore.getBestFrame(spec.agentId);
    if (bestFrame) {
      emit({
        type: 'STATE_DELTA',
        delta: [{
          op: 'add' as const,
          path: `/frames/${spec.agentId}`,
          value: frames,
        }],
      });
    }
  }

  emitText(emit, `All panels composed. ${results.filter(Boolean).length}/4 agents completed successfully.`);
  emit({ type: 'STEP_FINISHED', stepName: 'compose' });

  // STAGE 7: ANSWER — generate synthesis
  emit({ type: 'STEP_STARTED', stepName: 'answer' });

  const synthesis = await generateSynthesis(query, company.name, specs, frameStore);

  const wallClockMs = Date.now() - startTime;

  emitText(emit, synthesis);

  emit({
    type: 'STATE_DELTA',
    delta: [
      { op: 'replace' as const, path: '/stage', value: 'done' },
      { op: 'replace' as const, path: '/wallClockMs', value: wallClockMs },
      { op: 'add' as const, path: '/synthesis', value: synthesis },
    ],
  });

  emit({ type: 'STEP_FINISHED', stepName: 'answer' });
}
