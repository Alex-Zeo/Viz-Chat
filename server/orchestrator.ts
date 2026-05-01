import { v4 as uuid } from 'uuid';
import type { ParsedQuery, AgentSpec, EmitFn, VizType, DataProfile } from './types.js';
import { getCompanyBySlug, getDataProfile, getDataSlice } from './db.js';
import { rankVizTypes } from './ranker.js';
import { DESIGN_TOKENS_CSS } from './design-tokens.js';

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

  // STAGE 5: BUILD (STUB -- implemented in Task 15)
  emit({ type: 'STEP_STARTED', stepName: 'build' });
  emitText(emit, 'Building visualizations... (CDP agents will be wired in Task 15)');
  emit({ type: 'STEP_FINISHED', stepName: 'build' });

  // STAGE 6: COMPOSE (STUB -- implemented in Task 15)
  emit({ type: 'STEP_STARTED', stepName: 'compose' });
  emitText(emit, 'Compositing panels... (Compositor wired in Task 15)');
  emit({ type: 'STEP_FINISHED', stepName: 'compose' });

  // STAGE 7: ANSWER (STUB -- implemented in Task 15)
  emit({ type: 'STEP_STARTED', stepName: 'answer' });
  const wallClockMs = Date.now() - startTime;
  emitText(
    emit,
    `Analysis complete for ${company.name}. Wall clock: ${wallClockMs}ms. (Synthesis will be generated in Task 15)`,
  );
  emit({
    type: 'STATE_DELTA',
    delta: [
      { op: 'replace' as const, path: '/stage', value: 'done' },
      { op: 'replace' as const, path: '/wallClockMs', value: wallClockMs },
    ],
  });
  emit({ type: 'STEP_FINISHED', stepName: 'answer' });
}
