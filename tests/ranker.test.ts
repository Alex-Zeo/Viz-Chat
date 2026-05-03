import { describe, it, expect } from 'vitest';
import {
  scoreRelevance,
  scoreFit,
  scoreDiversity,
  rankVizTypes,
} from '../server/ranker.js';
import type { VizType, ParsedQuery, DataProfile } from '../server/types.js';
import { getVizById } from '../server/viz-catalog.js';

// ─── Shared fixtures ───────────────────────────────────────────────────────

const lineChart = getVizById('line')!;
const barChart = getVizById('bar')!;
const choropleth = getVizById('choropleth')!;
const pie = getVizById('pie')!;

const trendQuery: ParsedQuery = {
  intents: ['trend'],
  entities: [],
  rawQuery: 'show me trends over time',
};

const geoQuery: ParsedQuery = {
  intents: ['geographic'],
  entities: [],
  rawQuery: 'show sales by region on a map',
};

const comparisonQuery: ParsedQuery = {
  intents: ['comparison'],
  entities: [],
  rawQuery: 'compare values across categories',
};

const emptyQuery: ParsedQuery = {
  intents: [],
  entities: [],
  rawQuery: '',
};

/** Data with a time series and numeric columns */
const timeSeriesData: DataProfile = {
  tables: ['events'],
  columns: {
    date: { dtype: 'string', cardinality: 365, nullable: false },
    revenue: { dtype: 'numeric', cardinality: 365, nullable: false },
  },
  rows: 365,
  timeRange: { start: '2024-01-01', end: '2024-12-31' },
};

/** Data with categorical + numeric columns, no time range */
const categoricalData: DataProfile = {
  tables: ['sales'],
  columns: {
    region: { dtype: 'categorical', cardinality: 8, nullable: false },
    sales: { dtype: 'numeric', cardinality: 500, nullable: false },
  },
  rows: 100,
};

/** Data with only numeric columns, no categories, no time range */
const numericOnlyData: DataProfile = {
  tables: ['metrics'],
  columns: {
    score: { dtype: 'numeric', cardinality: 100, nullable: false },
  },
  rows: 50,
};

/** Tiny dataset that likely fails minDataPoints for many viz types */
const tinyData: DataProfile = {
  tables: ['small'],
  columns: {
    value: { dtype: 'numeric', cardinality: 2, nullable: false },
  },
  rows: 2,
};

// ─── scoreRelevance ────────────────────────────────────────────────────────

describe('scoreRelevance()', () => {
  it('scores high relevance when intent matches viz whenToUse (trend → line chart)', () => {
    const score = scoreRelevance(trendQuery, lineChart);
    // "trend" intent keywords appear in line chart's whenToUse
    expect(score).toBeGreaterThan(0.5);
  });

  it('scores low relevance for completely mismatched intents (geographic → line chart)', () => {
    const score = scoreRelevance(geoQuery, lineChart);
    // "geographic" keywords don't appear in line chart's whenToUse
    expect(score).toBeLessThan(0.3);
  });

  it('scores high relevance when geographic intent matches choropleth', () => {
    const score = scoreRelevance(geoQuery, choropleth);
    expect(score).toBeGreaterThan(0.5);
  });

  it('scores 0 when both intents and entities are empty', () => {
    const score = scoreRelevance(emptyQuery, lineChart);
    expect(score).toBe(0);
  });

  it('returns value between 0 and 1 inclusive', () => {
    const score = scoreRelevance(trendQuery, lineChart);
    expect(score).toBeGreaterThanOrEqual(0);
    expect(score).toBeLessThanOrEqual(1);
  });

  it('entity match adds bonus relevance', () => {
    const withEntities: ParsedQuery = {
      intents: ['trend'],
      entities: ['time'],   // 'time' appears in line chart whenToUse
      rawQuery: 'show time trends',
    };
    const withoutEntities: ParsedQuery = {
      intents: ['trend'],
      entities: [],
      rawQuery: 'show trends',
    };
    const scoreWith = scoreRelevance(withEntities, lineChart);
    const scoreWithout = scoreRelevance(withoutEntities, lineChart);
    expect(scoreWith).toBeGreaterThanOrEqual(scoreWithout);
  });

  it('multiple intents: partial match scores between 0 and 1', () => {
    const multiQuery: ParsedQuery = {
      intents: ['trend', 'geographic'],  // only 'trend' matches line chart
      entities: [],
      rawQuery: 'trend on map',
    };
    const score = scoreRelevance(multiQuery, lineChart);
    expect(score).toBeGreaterThan(0);
    expect(score).toBeLessThan(1);
  });
});

// ─── scoreFit ─────────────────────────────────────────────────────────────

describe('scoreFit()', () => {
  it('scores 1.0 when all requirements are met (time series → line chart)', () => {
    const score = scoreFit(timeSeriesData, lineChart);
    // Line chart requires time + numeric + minDataPoints:3 + minSeries:1 — all met
    expect(score).toBeCloseTo(1.0, 1);
  });

  it('scores below 1.0 when time requirement is missing (no timeRange → line chart)', () => {
    const score = scoreFit(categoricalData, lineChart);
    // Line chart requiresTime but categoricalData has no timeRange — at most 3/4 checks pass
    expect(score).toBeLessThanOrEqual(0.75);
    expect(score).toBeLessThan(1.0);
  });

  it('scores high when categorical + numeric data matches bar chart', () => {
    const score = scoreFit(categoricalData, barChart);
    // Bar chart requires categorical + numeric — both present
    expect(score).toBeGreaterThan(0.7);
  });

  it('scores low when data has far fewer rows than minDataPoints', () => {
    const score = scoreFit(tinyData, getVizById('histogram')!);
    // Histogram requires minDataPoints:20, tinyData has rows:2
    expect(score).toBeLessThan(0.8);
  });

  it('returns value between 0 and 1 inclusive', () => {
    const score = scoreFit(numericOnlyData, lineChart);
    expect(score).toBeGreaterThanOrEqual(0);
    expect(score).toBeLessThanOrEqual(1);
  });

  it('scores gauge chart highly with single numeric column (minimal requirements)', () => {
    const score = scoreFit(numericOnlyData, getVizById('gauge')!);
    // Gauge requires numeric + minDataPoints:1 + minSeries:1 — all met
    expect(score).toBeGreaterThan(0.8);
  });
});

// ─── scoreDiversity ────────────────────────────────────────────────────────

describe('scoreDiversity()', () => {
  it('returns 1.0 when no same-category viz is already selected', () => {
    // lineChart is 'trends'; pass a 'comparison' viz as already selected
    const score = scoreDiversity(lineChart, [barChart]);
    expect(score).toBe(1.0);
  });

  it('returns 0.7 when one same-category viz is already selected', () => {
    const areaChart = getVizById('area')!; // also 'trends'
    const score = scoreDiversity(lineChart, [areaChart]);
    expect(score).toBeCloseTo(0.7, 10);
  });

  it('returns 0.4 when two same-category viz are already selected', () => {
    const area = getVizById('area')!;
    const stackedArea = getVizById('stacked-area')!;
    const score = scoreDiversity(lineChart, [area, stackedArea]);
    expect(score).toBeCloseTo(0.4, 10);
  });

  it('floors at 0.0 when many same-category viz are already selected', () => {
    const area = getVizById('area')!;
    const stackedArea = getVizById('stacked-area')!;
    const stepLine = getVizById('step-line')!;
    // 3 same-category would give 1 - 0.9 = 0.1, adding more goes <= 0
    const score = scoreDiversity(lineChart, [area, stackedArea, stepLine, barChart]);
    expect(score).toBeGreaterThanOrEqual(0);
    // With 3 trend entries: 1.0 - 0.3*3 = 0.1 (barChart is different category, not counted)
    expect(score).toBeCloseTo(0.1, 10);
  });

  it('returns 0.0 (not negative) when penalty exceeds 1.0', () => {
    // 4 same-category entries → 1.0 - 1.2 = -0.2 → floored to 0
    const area = getVizById('area')!;
    const stackedArea = getVizById('stacked-area')!;
    const stepLine = getVizById('step-line')!;
    const anotherLine: VizType = { ...lineChart, id: 'fake-trend' }; // same category
    const score = scoreDiversity(lineChart, [area, stackedArea, stepLine, anotherLine]);
    expect(score).toBe(0);
  });

  it('returns 1.0 when alreadySelected is empty', () => {
    const score = scoreDiversity(lineChart, []);
    expect(score).toBe(1.0);
  });
});

// ─── rankVizTypes ─────────────────────────────────────────────────────────

describe('rankVizTypes()', () => {
  it('returns exactly topN results by default (4)', () => {
    const results = rankVizTypes(trendQuery, timeSeriesData);
    expect(results).toHaveLength(4);
  });

  it('returns exactly topN results when explicitly specified', () => {
    const results = rankVizTypes(trendQuery, timeSeriesData, undefined, 3);
    expect(results).toHaveLength(3);
  });

  it('returns fewer results than topN when catalog is smaller', () => {
    const smallCatalog = [lineChart, barChart];
    const results = rankVizTypes(trendQuery, timeSeriesData, smallCatalog, 5);
    expect(results.length).toBeLessThanOrEqual(2);
  });

  it('diversifies across categories — top 4 should not all be from the same category', () => {
    const results = rankVizTypes(trendQuery, timeSeriesData);
    const categories = new Set(results.map((r) => r.vizType.category));
    expect(categories.size).toBeGreaterThan(1);
  });

  it('handles empty intents — still returns topN results', () => {
    const results = rankVizTypes(emptyQuery, categoricalData);
    expect(results).toHaveLength(4);
  });

  it('total score matches 0.5*relevance + 0.3*fit + 0.2*diversity for each result', () => {
    const results = rankVizTypes(comparisonQuery, categoricalData);
    for (const r of results) {
      const expected = 0.5 * r.relevance + 0.3 * r.fit + 0.2 * r.diversity;
      expect(r.total).toBeCloseTo(expected, 10);
    }
  });

  it('all returned scores are in [0, 1]', () => {
    const results = rankVizTypes(geoQuery, timeSeriesData);
    for (const r of results) {
      expect(r.relevance).toBeGreaterThanOrEqual(0);
      expect(r.relevance).toBeLessThanOrEqual(1);
      expect(r.fit).toBeGreaterThanOrEqual(0);
      expect(r.fit).toBeLessThanOrEqual(1);
      expect(r.diversity).toBeGreaterThanOrEqual(0);
      expect(r.diversity).toBeLessThanOrEqual(1);
      expect(r.total).toBeGreaterThanOrEqual(0);
      expect(r.total).toBeLessThanOrEqual(1);
    }
  });

  it('no duplicate viz types in results', () => {
    const results = rankVizTypes(trendQuery, timeSeriesData);
    const ids = results.map((r) => r.vizType.id);
    const unique = new Set(ids);
    expect(unique.size).toBe(ids.length);
  });

  it('accepts a custom catalog subset', () => {
    const customCatalog = [lineChart, barChart, pie];
    const results = rankVizTypes(trendQuery, timeSeriesData, customCatalog, 2);
    expect(results).toHaveLength(2);
    const allFromCatalog = results.every((r) =>
      customCatalog.some((v) => v.id === r.vizType.id)
    );
    expect(allFromCatalog).toBe(true);
  });

  it('trend query on time-series data puts line/area chart in top results', () => {
    const results = rankVizTypes(trendQuery, timeSeriesData);
    const topIds = results.map((r) => r.vizType.id);
    const hasTrendViz = topIds.some((id) =>
      ['line', 'area', 'stacked-area', 'step-line'].includes(id)
    );
    expect(hasTrendViz).toBe(true);
  });

  it('each result has a unique dimensionId (hard dimension constraint)', () => {
    const results = rankVizTypes(trendQuery, timeSeriesData);
    const dimIds = results.map((r) => r.dimensionId);
    expect(dimIds.every(id => typeof id === 'string' && id.length > 0)).toBe(true);
    const unique = new Set(dimIds);
    expect(unique.size).toBe(results.length);
  });

  it('each result has a non-empty dimensionGoal string', () => {
    const results = rankVizTypes(comparisonQuery, categoricalData);
    expect(results.every(r => typeof r.dimensionGoal === 'string' && r.dimensionGoal.length > 0)).toBe(true);
  });

  it('dimensionId uniqueness holds across multiple query types', () => {
    for (const [query, data] of [
      [trendQuery, timeSeriesData],
      [comparisonQuery, categoricalData],
      [geoQuery, timeSeriesData],
      [emptyQuery, categoricalData],
    ] as const) {
      const results = rankVizTypes(query, data);
      const dimIds = results.map(r => r.dimensionId);
      const unique = new Set(dimIds);
      expect(unique.size).toBe(results.length);
    }
  });
});
