import type { VizType, VizScore, ParsedQuery, DataProfile } from './types.js';
import { VIZ_CATALOG } from './viz-catalog.js';

// ─── Intent keyword map ────────────────────────────────────────────────────
// Each intent maps to keywords searched (case-insensitive) in viz.whenToUse
const INTENT_KEYWORDS: Record<string, string[]> = {
  trend:        ['trend', 'over time', 'change', 'continuous', 'rate of change'],
  comparison:   ['compare', 'versus', 'between', 'across', 'side-by-side', 'groups'],
  distribution: ['spread', 'distribution', 'frequency', 'density', 'histogram', 'quartile'],
  composition:  ['part-to-whole', 'proportion', 'share', 'composition', 'breakdown', 'total'],
  relationship: ['correlation', 'relationship', 'cluster', 'outlier', 'dimensions'],
  risk:         ['risk', 'anomaly', 'deviation', 'threshold', 'outlier'],
  flow:         ['flow', 'funnel', 'conversion', 'path', 'pipeline', 'stage'],
  performance:  ['performance', 'metric', 'kpi', 'score', 'target', 'goal'],
  geographic:   ['region', 'location', 'map', 'geographic', 'spatial'],
};

// ─── scoreRelevance ────────────────────────────────────────────────────────

/**
 * Score how well a viz matches the query's intents and entities.
 * Returns a value in [0, 1].
 */
export function scoreRelevance(query: ParsedQuery, viz: VizType): number {
  const { intents, entities } = query;
  const haystack = viz.whenToUse.toLowerCase();

  if (intents.length === 0 && entities.length === 0) return 0;

  let matched = 0;
  let total = intents.length;

  // Score each intent: count as matched if ANY keyword for that intent appears
  for (const intent of intents) {
    const keywords = INTENT_KEYWORDS[intent.toLowerCase()] ?? [intent.toLowerCase()];
    const hits = keywords.some((kw) => haystack.includes(kw));
    if (hits) matched++;
  }

  let base = total > 0 ? matched / total : 0;

  // Bonus: entity words that appear in whenToUse (up to 0.2 bonus, capped at 1)
  if (entities.length > 0) {
    const entityMatches = entities.filter((e) =>
      haystack.includes(e.toLowerCase())
    ).length;
    const entityBonus = (entityMatches / entities.length) * 0.2;
    base = Math.min(1, base + entityBonus);
  }

  return base;
}

// ─── scoreFit ─────────────────────────────────────────────────────────────

/**
 * Determine whether the data profile satisfies the viz's data requirements.
 * Returns a value in [0, 1] based on the fraction of requirements met.
 */
export function scoreFit(data: DataProfile, viz: VizType): number {
  const req = viz.dataRequirements;
  const checks: boolean[] = [];

  // Time series requirement
  if (req.requiresTime) {
    checks.push(data.timeRange !== undefined);
  }

  // Categorical columns requirement
  if (req.requiresCategorical) {
    const hasCategorical = Object.values(data.columns).some(
      (col) => col.dtype === 'categorical' || col.dtype === 'string' || col.dtype === 'text'
    );
    checks.push(hasCategorical);
  }

  // Numeric columns requirement
  if (req.requiresNumeric) {
    const hasNumeric = Object.values(data.columns).some(
      (col) =>
        col.dtype === 'numeric' ||
        col.dtype === 'integer' ||
        col.dtype === 'float' ||
        col.dtype === 'number'
    );
    checks.push(hasNumeric);
  }

  // Minimum data points requirement
  if (req.minDataPoints !== undefined) {
    checks.push(data.rows >= req.minDataPoints);
  }

  // Minimum series requirement — use segments if available, otherwise assume 1
  const seriesCount = data.segments ? data.segments.length : 1;
  checks.push(seriesCount >= req.minSeries);

  // If no checks were applicable, return a neutral score
  if (checks.length === 0) return 1;

  return checks.filter(Boolean).length / checks.length;
}

// ─── scoreDiversity ────────────────────────────────────────────────────────

/**
 * Penalise selecting multiple viz types from the same category.
 * Starts at 1.0, subtracts 0.3 per already-selected viz in the same category.
 * Floors at 0.0.
 */
export function scoreDiversity(viz: VizType, alreadySelected: VizType[]): number {
  const sameCategory = alreadySelected.filter((v) => v.category === viz.category).length;
  return Math.max(0, 1.0 - 0.3 * sameCategory);
}

// ─── rankVizTypes ─────────────────────────────────────────────────────────

/**
 * Greedy rank-with-diversity selection.
 * 1. Pre-compute relevance and fit for every viz.
 * 2. Iteratively pick the candidate that maximises
 *    0.5*relevance + 0.3*fit + 0.2*diversity(given already selected)
 * 3. Repeat until topN results are collected.
 */
export function rankVizTypes(
  query: ParsedQuery,
  data: DataProfile,
  catalog: VizType[] = VIZ_CATALOG,
  topN: number = 4
): VizScore[] {
  // Pre-compute static scores for all catalog entries
  type Candidate = { vizType: VizType; relevance: number; fit: number };
  const candidates: Candidate[] = catalog.map((viz) => ({
    vizType: viz,
    relevance: scoreRelevance(query, viz),
    fit: scoreFit(data, viz),
  }));

  const selected: VizScore[] = [];
  const remaining = new Set(candidates.map((_, i) => i));

  const limit = Math.min(topN, catalog.length);

  while (selected.length < limit && remaining.size > 0) {
    let bestIdx = -1;
    let bestScore = -Infinity;

    for (const idx of remaining) {
      const c = candidates[idx];
      const diversity = scoreDiversity(
        c.vizType,
        selected.map((s) => s.vizType)
      );
      const total = 0.5 * c.relevance + 0.3 * c.fit + 0.2 * diversity;
      if (total > bestScore) {
        bestScore = total;
        bestIdx = idx;
      }
    }

    if (bestIdx === -1) break;

    const best = candidates[bestIdx];
    const diversity = scoreDiversity(
      best.vizType,
      selected.map((s) => s.vizType)
    );

    selected.push({
      vizType: best.vizType,
      relevance: best.relevance,
      fit: best.fit,
      diversity,
      total: 0.5 * best.relevance + 0.3 * best.fit + 0.2 * diversity,
    });

    remaining.delete(bestIdx);
  }

  return selected;
}
