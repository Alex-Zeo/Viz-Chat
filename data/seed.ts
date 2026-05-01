import Database from 'better-sqlite3';
import { readFileSync, existsSync, unlinkSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DB_PATH = join(__dirname, 'demo.db');
const SCHEMA_PATH = join(__dirname, 'schema.sql');

// -- Deterministic PRNG (mulberry32) -----------------------------------------
function mulberry32(seed: number) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(0xdeadbeef);

function rand(min: number, max: number) {
  return min + rng() * (max - min);
}

function randInt(min: number, max: number) {
  return Math.floor(rand(min, max + 1));
}

function jitter(base: number, pct = 0.08) {
  return base * (1 + (rng() - 0.5) * 2 * pct);
}

// -- Date helpers -------------------------------------------------------------
const MONTHS = [
  '2025-01', '2025-02', '2025-03', '2025-04',
  '2025-05', '2025-06', '2025-07', '2025-08',
  '2025-09', '2025-10', '2025-11', '2025-12',
];

// Grow a value over 12 months with seasonal + random noise
function growSeries(
  start: number,
  growth: number,
  noise: number,
): number[] {
  const out: number[] = [];
  let v = start;
  for (let i = 0; i < 12; i++) {
    const seasonal = 1 + 0.04 * Math.sin((Math.PI * i) / 6);
    v *= 1 + growth + (rng() - 0.5) * noise;
    out.push(v * seasonal);
  }
  return out;
}

// -- Companies ----------------------------------------------------------------
interface CompanyDef {
  slug: string;
  name: string;
  sector: string;
  tagline: string;
}

const COMPANIES: CompanyDef[] = [
  { slug: 'meridian-capital',    name: 'Meridian Capital',    sector: 'Finance',         tagline: 'Enterprise wealth management' },
  { slug: 'velocity-growth',     name: 'Velocity Growth',     sector: 'Sales/Marketing', tagline: 'Growth-stage SaaS marketing' },
  { slug: 'neuralforge-labs',    name: 'NeuralForge Labs',    sector: 'Data Science',    tagline: 'ML model development platform' },
  { slug: 'cloudpulse-systems',  name: 'CloudPulse Systems',  sector: 'Product/Ops',     tagline: 'Cloud infrastructure monitoring' },
];

// -- Setup --------------------------------------------------------------------
if (existsSync(DB_PATH)) unlinkSync(DB_PATH);

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
const schema = readFileSync(SCHEMA_PATH, 'utf8');
db.exec(schema);

// -- Insert helpers -----------------------------------------------------------
const insertCompany = db.prepare(
  'INSERT INTO companies (slug, name, sector, tagline) VALUES (?, ?, ?, ?)'
);
const insertTs = db.prepare(
  'INSERT INTO time_series (company_id, metric, segment, period, value, target, unit) VALUES (?, ?, ?, ?, ?, ?, ?)'
);
const insertBd = db.prepare(
  'INSERT INTO breakdowns (company_id, dimension, category, parent, value, period) VALUES (?, ?, ?, ?, ?, ?)'
);
const insertFl = db.prepare(
  'INSERT INTO flows (company_id, flow_type, source, target, value, period) VALUES (?, ?, ?, ?, ?, ?)'
);
const insertEn = db.prepare(
  'INSERT INTO entities (company_id, entity_type, name, attributes) VALUES (?, ?, ?, ?)'
);
const insertDi = db.prepare(
  'INSERT INTO distributions (company_id, metric, segment, value) VALUES (?, ?, ?, ?)'
);
const insertEv = db.prepare(
  'INSERT INTO events (company_id, event_type, name, started_at, ended_at, status, severity, metadata) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
);
const insertGm = db.prepare(
  'INSERT INTO geo_metrics (company_id, region, metric, value, period) VALUES (?, ?, ?, ?, ?)'
);

// -- Per-company seed helpers -------------------------------------------------

function seedTimeSeries(
  companyId: number,
  metrics: Array<{
    name: string;
    start: number;
    growth: number;
    noise: number;
    unit: string;
    segments?: string[];
  }>,
): number {
  let count = 0;
  for (const m of metrics) {
    const allSegments: Array<string | null> = m.segments
      ? [null, ...m.segments]
      : [null];
    for (const seg of allSegments) {
      const startAdj = seg ? m.start * (0.2 + rng() * 0.5) : m.start;
      const series = growSeries(startAdj, m.growth, m.noise);
      for (let i = 0; i < 12; i++) {
        const value = series[i];
        const target = value * (1 + rand(0.02, 0.12));
        insertTs.run(companyId, m.name, seg, MONTHS[i], value, target, m.unit);
        count++;
      }
    }
  }
  return count;
}

function seedBreakdowns(
  companyId: number,
  dimensions: Array<{
    dimension: string;
    categories: Array<{ name: string; parent?: string; base: number }>;
  }>,
  period = '2025-12',
): number {
  let count = 0;
  for (const dim of dimensions) {
    for (const cat of dim.categories) {
      insertBd.run(
        companyId,
        dim.dimension,
        cat.name,
        cat.parent ?? null,
        jitter(cat.base),
        period,
      );
      count++;
    }
  }
  return count;
}

function seedFlows(
  companyId: number,
  flowType: string,
  edges: Array<{ source: string; target: string; base: number }>,
): number {
  let count = 0;
  for (const period of ['2025-06', '2025-09', '2025-12']) {
    for (const edge of edges) {
      insertFl.run(
        companyId,
        flowType,
        edge.source,
        edge.target,
        jitter(edge.base),
        period,
      );
      count++;
    }
  }
  return count;
}

function seedEntities(
  companyId: number,
  entities: Array<{ type: string; name: string; attrs: object }>,
): number {
  let count = 0;
  for (const e of entities) {
    insertEn.run(companyId, e.type, e.name, JSON.stringify(e.attrs));
    count++;
  }
  return count;
}

function seedDistributions(
  companyId: number,
  specs: Array<{
    metric: string;
    min: number;
    max: number;
    buckets: number;
    segments?: string[];
  }>,
): number {
  let count = 0;
  for (const spec of specs) {
    const allSegs: Array<string | null> = spec.segments
      ? [null, ...spec.segments]
      : [null];
    for (const seg of allSegs) {
      for (let b = 0; b < spec.buckets; b++) {
        const u = rng();
        const v = spec.min + (spec.max - spec.min) * Math.pow(u, 1.5);
        insertDi.run(companyId, spec.metric, seg, v);
        count++;
      }
    }
  }
  return count;
}

interface EventSpec {
  type: string;
  name: string;
  startedAt: string;
  endedAt?: string;
  status: string;
  severity?: string;
  metadata?: object;
}

function seedEvents(companyId: number, evts: EventSpec[]): number {
  let count = 0;
  for (const e of evts) {
    insertEv.run(
      companyId,
      e.type,
      e.name,
      e.startedAt,
      e.endedAt ?? null,
      e.status,
      e.severity ?? null,
      JSON.stringify(e.metadata ?? {}),
    );
    count++;
  }
  return count;
}

function seedGeoMetrics(
  companyId: number,
  regions: string[],
  metrics: Array<{ name: string; base: number; unit: string }>,
): number {
  let count = 0;
  for (const period of ['2025-06', '2025-09', '2025-12']) {
    for (const region of regions) {
      for (const m of metrics) {
        insertGm.run(
          companyId,
          region,
          m.name,
          jitter(m.base),
          period,
        );
        count++;
      }
    }
  }
  return count;
}

// ============================================================================
// Main seed transaction
// ============================================================================
const seed = db.transaction(() => {
  const totals: Record<string, number> = {};

  // -- Insert companies -------------------------------------------------------
  const companyIds: Record<string, number> = {};
  for (const c of COMPANIES) {
    const result = insertCompany.run(c.slug, c.name, c.sector, c.tagline);
    companyIds[c.slug] = result.lastInsertRowid as number;
  }

  // ==========================================================================
  // 1. Meridian Capital (Finance)
  // ==========================================================================
  const mc = companyIds['meridian-capital'];

  // time_series: 5 metrics x (1 total + 3 segments) x 12 months = 240
  totals['ts_mc'] = seedTimeSeries(mc, [
    { name: 'revenue',    start: 14200000,    growth: 0.025,  noise: 0.05, unit: 'USD',   segments: ['institutional', 'retail', 'private'] },
    { name: 'margin',     start: 0.28,        growth: 0.004,  noise: 0.03, unit: '%',     segments: ['institutional', 'retail', 'private'] },
    { name: 'aum',        start: 2100000000,  growth: 0.018,  noise: 0.04, unit: 'USD',   segments: ['institutional', 'retail', 'private'] },
    { name: 'churn_rate', start: 0.024,       growth: -0.003, noise: 0.04, unit: '%',     segments: ['institutional', 'retail', 'private'] },
    { name: 'nps',        start: 42,          growth: 0.01,   noise: 0.06, unit: 'score', segments: ['institutional', 'retail', 'private'] },
  ]);

  totals['bd_mc'] = seedBreakdowns(mc, [
    {
      dimension: 'revenue_by_product',
      categories: [
        { name: 'Fixed Income', base: 5200000 },
        { name: 'Equity',       base: 4100000 },
        { name: 'Alternatives', base: 2800000 },
        { name: 'Advisory Fees',base: 1900000 },
        { name: 'Currency',     base:  900000 },
      ],
    },
    {
      dimension: 'costs_by_department',
      categories: [
        { name: 'Operations',  base: 3100000 },
        { name: 'Technology',  base: 2200000 },
        { name: 'Compliance',  base: 1500000 },
        { name: 'HR',          base: 1200000 },
        { name: 'Marketing',   base:  700000 },
      ],
    },
  ]);

  totals['fl_mc'] = seedFlows(mc, 'fund_flow', [
    { source: 'Pension Funds',   target: 'Equity Pool',     base: 320000000 },
    { source: 'Pension Funds',   target: 'Fixed Income',    base: 280000000 },
    { source: 'Family Offices',  target: 'Alternatives',    base: 150000000 },
    { source: 'HNW Individuals', target: 'Advisory',        base:  90000000 },
    { source: 'Equity Pool',     target: 'US Equities',     base: 200000000 },
    { source: 'Fixed Income',    target: 'Bonds Portfolio', base: 250000000 },
  ]);

  totals['en_mc'] = seedEntities(mc, [
    { type: 'client',    name: 'Apex Pension Fund',     attrs: { aum: 480000000, tier: 'institutional' } },
    { type: 'client',    name: 'Orion Family Office',   attrs: { aum: 210000000, tier: 'private' } },
    { type: 'client',    name: 'Brightwell Endowment',  attrs: { aum: 340000000, tier: 'institutional' } },
    { type: 'client',    name: 'Summit HNW Group',      attrs: { aum:  95000000, tier: 'retail' } },
    { type: 'client',    name: 'Palisade Sovereign',    attrs: { aum: 720000000, tier: 'institutional' } },
    { type: 'portfolio', name: 'Global Equity Alpha',   attrs: { strategy: 'long-only', sharpe: 1.42 } },
    { type: 'portfolio', name: 'Multi-Asset Income',    attrs: { strategy: 'income',    sharpe: 0.98 } },
    { type: 'portfolio', name: 'Absolute Return',       attrs: { strategy: 'hedge',     sharpe: 1.21 } },
    { type: 'portfolio', name: 'Fixed Income Core',     attrs: { strategy: 'passive',   sharpe: 0.72 } },
    { type: 'advisor',   name: 'Sarah Mitchell',        attrs: { clients: 12, aum: 380000000 } },
    { type: 'advisor',   name: 'David Chen',            attrs: { clients: 8,  aum: 290000000 } },
    { type: 'advisor',   name: 'Priya Nair',            attrs: { clients: 15, aum: 510000000 } },
    { type: 'advisor',   name: 'Marco Rivera',          attrs: { clients: 6,  aum: 180000000 } },
    { type: 'advisor',   name: 'Kate Ashford',          attrs: { clients: 10, aum: 320000000 } },
    { type: 'fund',      name: 'Meridian Core Fund',    attrs: { nav: 1200000000 } },
    { type: 'fund',      name: 'Meridian Growth Fund',  attrs: { nav:  850000000 } },
    { type: 'fund',      name: 'Meridian Income Fund',  attrs: { nav:  650000000 } },
    { type: 'fund',      name: 'Meridian Alts Fund',    attrs: { nav:  420000000 } },
  ]);

  totals['di_mc'] = seedDistributions(mc, [
    { metric: 'client_returns',   min: -0.05, max: 0.32,        buckets: 60 },
    { metric: 'client_aum',       min: 1000000, max: 800000000, buckets: 60 },
    { metric: 'portfolio_sharpe', min: 0.2,   max: 2.5,         buckets: 50 },
    { metric: 'advisor_aum',      min: 50000000, max: 600000000, buckets: 50 },
    { metric: 'fund_nav_growth',  min: -0.08, max: 0.28,        buckets: 33 },
  ]);

  totals['ev_mc'] = seedEvents(mc, [
    { type: 'market_event',  name: 'Q1 Market Correction',      startedAt: '2025-02-10', endedAt: '2025-02-28', status: 'resolved', severity: 'high',   metadata: { impact_pct: -4.2 } },
    { type: 'market_event',  name: 'Rate Hike Announcement',    startedAt: '2025-05-01', endedAt: '2025-05-03', status: 'resolved', severity: 'medium', metadata: { basis_points: 25 } },
    { type: 'compliance',    name: 'Annual SEC Review',          startedAt: '2025-03-01', endedAt: '2025-03-15', status: 'resolved', severity: 'low',    metadata: { findings: 2 } },
    { type: 'compliance',    name: 'GDPR Audit',                 startedAt: '2025-07-14', endedAt: '2025-07-21', status: 'resolved', severity: 'low',    metadata: {} },
    { type: 'rebalance',     name: 'Q1 Portfolio Rebalance',     startedAt: '2025-03-31', endedAt: '2025-04-02', status: 'resolved', severity: 'info',   metadata: { portfolios_touched: 42 } },
    { type: 'rebalance',     name: 'Q2 Portfolio Rebalance',     startedAt: '2025-06-30', endedAt: '2025-07-02', status: 'resolved', severity: 'info',   metadata: { portfolios_touched: 44 } },
    { type: 'rebalance',     name: 'Q3 Portfolio Rebalance',     startedAt: '2025-09-30', endedAt: '2025-10-02', status: 'resolved', severity: 'info',   metadata: { portfolios_touched: 46 } },
    { type: 'client_onboard',name: 'Apex Pension Onboarding',    startedAt: '2025-01-15', endedAt: '2025-01-22', status: 'resolved', severity: 'info',   metadata: {} },
    { type: 'client_onboard',name: 'Palisade Sovereign Deal',    startedAt: '2025-04-05', endedAt: '2025-04-10', status: 'resolved', severity: 'info',   metadata: {} },
    { type: 'system',        name: 'Trading Platform Upgrade',   startedAt: '2025-08-10', endedAt: '2025-08-12', status: 'resolved', severity: 'medium', metadata: { downtime_min: 45 } },
    { type: 'system',        name: 'Risk Engine Maintenance',    startedAt: '2025-10-05', endedAt: '2025-10-06', status: 'resolved', severity: 'low',    metadata: {} },
    { type: 'risk_alert',    name: 'Concentration Risk Flag',    startedAt: '2025-11-18', status: 'active',   severity: 'medium', metadata: { portfolio: 'Equity Alpha' } },
    { type: 'product_launch',name: 'ESG Fund Launched',          startedAt: '2025-06-01', endedAt: '2025-06-01', status: 'resolved', severity: 'info',   metadata: { nav_initial: 100000000 } },
    { type: 'market_event',  name: 'Year-End Tax Optimization',  startedAt: '2025-12-01', endedAt: '2025-12-20', status: 'resolved', severity: 'low',    metadata: {} },
  ]);

  totals['gm_mc'] = seedGeoMetrics(
    mc,
    ['North America', 'Europe', 'Asia Pacific', 'Latin America', 'Middle East', 'Africa'],
    [
      { name: 'aum',     base: 400000000, unit: 'USD' },
      { name: 'clients', base: 85,        unit: 'count' },
    ],
  );

  // ==========================================================================
  // 2. Velocity Growth (Sales/Marketing)
  // ==========================================================================
  const vg = companyIds['velocity-growth'];

  totals['ts_vg'] = seedTimeSeries(vg, [
    { name: 'conversions', start: 1240,      growth: 0.035, noise: 0.08, unit: 'count', segments: ['organic', 'paid', 'referral'] },
    { name: 'cac',         start: 320,       growth: -0.01, noise: 0.06, unit: 'USD',   segments: ['organic', 'paid', 'referral'] },
    { name: 'ltv',         start: 8400,      growth: 0.02,  noise: 0.04, unit: 'USD',   segments: ['organic', 'paid', 'referral'] },
    { name: 'mrr',         start: 412000,    growth: 0.04,  noise: 0.05, unit: 'USD',   segments: ['organic', 'paid', 'referral'] },
    { name: 'pipeline',    start: 3800000,   growth: 0.03,  noise: 0.07, unit: 'USD',   segments: ['organic', 'paid', 'referral'] },
  ]);

  totals['bd_vg'] = seedBreakdowns(vg, [
    {
      dimension: 'leads_by_channel',
      categories: [
        { name: 'Google Ads',   base: 4200 },
        { name: 'Content/SEO',  base: 3100 },
        { name: 'LinkedIn Ads', base: 2800 },
        { name: 'Referral',     base: 1900 },
        { name: 'Direct',       base: 1400 },
        { name: 'Webinar',      base:  800 },
      ],
    },
    {
      dimension: 'conversion_by_stage',
      categories: [
        { name: 'Awareness to Interest', base: 0.38 },
        { name: 'Interest to Trial',     base: 0.22 },
        { name: 'Trial to Closed',       base: 0.14 },
        { name: 'Closed to Expanded',    base: 0.31 },
      ],
    },
  ]);

  totals['fl_vg'] = seedFlows(vg, 'funnel', [
    { source: 'Impression',     target: 'Click',          base: 180000 },
    { source: 'Click',          target: 'Landing Page',   base:  45000 },
    { source: 'Landing Page',   target: 'Lead Form',      base:  14000 },
    { source: 'Lead Form',      target: 'Qualified Lead', base:   5600 },
    { source: 'Qualified Lead', target: 'Demo',           base:   2100 },
    { source: 'Demo',           target: 'Proposal',       base:   1200 },
    { source: 'Proposal',       target: 'Closed Won',     base:    480 },
  ]);

  totals['en_vg'] = seedEntities(vg, [
    { type: 'campaign', name: 'Q1 SaaS Awareness',        attrs: { channel: 'google',   budget: 85000,  status: 'completed' } },
    { type: 'campaign', name: 'Spring Inbound Push',       attrs: { channel: 'content',  budget: 40000,  status: 'completed' } },
    { type: 'campaign', name: 'Mid-Market ABM',            attrs: { channel: 'linkedin', budget: 120000, status: 'active' } },
    { type: 'campaign', name: 'Q3 Retargeting',            attrs: { channel: 'paid',     budget: 65000,  status: 'active' } },
    { type: 'campaign', name: 'Partner Referral Program',  attrs: { channel: 'referral', budget: 30000,  status: 'active' } },
    { type: 'segment',  name: 'Enterprise (>500 seats)',   attrs: { ltv_avg: 42000, size: 'enterprise' } },
    { type: 'segment',  name: 'Mid-Market (50-500)',       attrs: { ltv_avg: 12000, size: 'mid-market' } },
    { type: 'segment',  name: 'SMB (<50)',                 attrs: { ltv_avg: 3200,  size: 'smb' } },
    { type: 'channel',  name: 'Google Ads',                attrs: { cac: 310, roas: 4.2 } },
    { type: 'channel',  name: 'LinkedIn',                  attrs: { cac: 480, roas: 2.8 } },
    { type: 'channel',  name: 'Content/SEO',               attrs: { cac: 120, roas: 8.1 } },
    { type: 'channel',  name: 'Referral',                  attrs: { cac: 90,  roas: 11.2 } },
    { type: 'channel',  name: 'Events',                    attrs: { cac: 620, roas: 2.1 } },
    { type: 'rep',      name: 'Jordan Walsh',              attrs: { quota: 800000, attainment: 0.94 } },
    { type: 'rep',      name: 'Alex Kim',                  attrs: { quota: 700000, attainment: 1.12 } },
    { type: 'rep',      name: 'Morgan Price',              attrs: { quota: 800000, attainment: 0.87 } },
    { type: 'rep',      name: 'Taylor Brooks',             attrs: { quota: 600000, attainment: 1.05 } },
    { type: 'rep',      name: 'Casey Nguyen',              attrs: { quota: 700000, attainment: 0.78 } },
  ]);

  totals['di_vg'] = seedDistributions(vg, [
    { metric: 'deal_size',     min: 500,  max: 200000, buckets: 60 },
    { metric: 'time_to_close', min: 7,    max: 180,    buckets: 60 },
    { metric: 'nps_score',     min: -100, max: 100,    buckets: 50 },
    { metric: 'cac_variance',  min: 50,   max: 800,    buckets: 50 },
  ]);

  totals['ev_vg'] = seedEvents(vg, [
    { type: 'campaign_launch', name: 'Q1 Brand Campaign',          startedAt: '2025-01-06', endedAt: '2025-03-31', status: 'resolved', severity: 'info',   metadata: { spend: 85000 } },
    { type: 'ab_test',         name: 'Landing Page Headline AB',   startedAt: '2025-02-15', endedAt: '2025-03-15', status: 'resolved', severity: 'low',    metadata: { winner: 'variant_b', lift: 0.14 } },
    { type: 'milestone',       name: '$5M ARR Milestone',          startedAt: '2025-03-22', status: 'resolved', severity: 'info', metadata: {} },
    { type: 'campaign_launch', name: 'Spring ABM Push',            startedAt: '2025-04-01', endedAt: '2025-06-30', status: 'resolved', severity: 'info',   metadata: { spend: 120000 } },
    { type: 'ab_test',         name: 'Email Subject AB',           startedAt: '2025-05-01', endedAt: '2025-05-21', status: 'resolved', severity: 'low',    metadata: { winner: 'variant_a', lift: 0.09 } },
    { type: 'incident',        name: 'Lead Attribution Bug',       startedAt: '2025-06-10', endedAt: '2025-06-12', status: 'resolved', severity: 'high',   metadata: { leads_affected: 420 } },
    { type: 'milestone',       name: '10K Customers',              startedAt: '2025-07-14', status: 'resolved', severity: 'info', metadata: {} },
    { type: 'campaign_launch', name: 'Q3 Retargeting Wave',        startedAt: '2025-07-01', endedAt: '2025-09-30', status: 'resolved', severity: 'info',   metadata: { spend: 65000 } },
    { type: 'product_update',  name: 'New Pricing Tiers',          startedAt: '2025-08-15', status: 'resolved', severity: 'medium', metadata: {} },
    { type: 'ab_test',         name: 'Pricing Page CTA AB',        startedAt: '2025-09-01', endedAt: '2025-09-21', status: 'resolved', severity: 'low',    metadata: { winner: 'variant_b', lift: 0.22 } },
    { type: 'campaign_launch', name: 'Q4 Enterprise Push',         startedAt: '2025-10-01', endedAt: '2025-12-31', status: 'active',   severity: 'info',   metadata: { spend: 200000 } },
    { type: 'milestone',       name: '$10M ARR Milestone',         startedAt: '2025-11-08', status: 'resolved', severity: 'info', metadata: {} },
    { type: 'incident',        name: 'CRM Sync Outage',            startedAt: '2025-12-02', endedAt: '2025-12-02', status: 'resolved', severity: 'medium', metadata: { downtime_min: 95 } },
  ]);

  totals['gm_vg'] = seedGeoMetrics(
    vg,
    ['North America', 'EMEA', 'APAC', 'LATAM', 'ANZ', 'South Asia'],
    [
      { name: 'revenue',     base: 1200000, unit: 'USD' },
      { name: 'conversions', base: 320,     unit: 'count' },
    ],
  );

  // ==========================================================================
  // 3. NeuralForge Labs (Data Science)
  // ==========================================================================
  const nf = companyIds['neuralforge-labs'];

  totals['ts_nf'] = seedTimeSeries(nf, [
    { name: 'accuracy',      start: 0.87,   growth: 0.005,  noise: 0.02, unit: 'ratio', segments: ['nlp', 'vision', 'tabular'] },
    { name: 'latency',       start: 142,    growth: -0.02,  noise: 0.06, unit: 'ms',    segments: ['nlp', 'vision', 'tabular'] },
    { name: 'throughput',    start: 4800,   growth: 0.03,   noise: 0.05, unit: 'req/s', segments: ['nlp', 'vision', 'tabular'] },
    { name: 'training_cost', start: 28000,  growth: -0.015, noise: 0.07, unit: 'USD',   segments: ['nlp', 'vision', 'tabular'] },
  ]);

  totals['bd_nf'] = seedBreakdowns(nf, [
    {
      dimension: 'compute_by_model_type',
      categories: [
        { name: 'Transformer NLP',  base: 42000 },
        { name: 'CNN Vision',       base: 38000 },
        { name: 'GBM Tabular',      base: 12000 },
        { name: 'RL Agents',        base:  9000 },
        { name: 'Diffusion Models', base: 22000 },
        { name: 'Fine-tune Jobs',   base: 15000 },
      ],
    },
    {
      dimension: 'errors_by_category',
      categories: [
        { name: 'OOM',             base: 124 },
        { name: 'Data Format',     base:  89 },
        { name: 'Timeout',         base:  67 },
        { name: 'Convergence',     base:  42 },
        { name: 'Infra Error',     base:  31 },
      ],
    },
  ]);

  totals['fl_nf'] = seedFlows(nf, 'data_pipeline', [
    { source: 'Raw Storage',    target: 'Ingest Service', base: 2800000 },
    { source: 'Ingest Service', target: 'Preprocessor',  base: 2640000 },
    { source: 'Preprocessor',  target: 'Feature Store',  base: 2500000 },
    { source: 'Feature Store',  target: 'Training Queue', base: 1200000 },
    { source: 'Training Queue', target: 'Model Registry', base:  980000 },
    { source: 'Model Registry', target: 'Serving Layer',  base:  920000 },
    { source: 'Serving Layer',  target: 'Evaluation',     base:  880000 },
  ]);

  totals['en_nf'] = seedEntities(nf, [
    { type: 'model',      name: 'forge-nlp-v4',         attrs: { params: '7B',   accuracy: 0.921, status: 'production' } },
    { type: 'model',      name: 'forge-vision-v3',      attrs: { params: '1.3B', accuracy: 0.934, status: 'production' } },
    { type: 'model',      name: 'forge-tabular-v2',     attrs: { params: '150M', accuracy: 0.889, status: 'production' } },
    { type: 'model',      name: 'forge-nlp-v5-beta',    attrs: { params: '13B',  accuracy: 0.941, status: 'staging' } },
    { type: 'model',      name: 'forge-diffusion-v1',   attrs: { params: '850M', accuracy: 0.0,   status: 'experimental' } },
    { type: 'dataset',    name: 'CommonCrawl-2025',     attrs: { size_gb: 4200, records: 18000000000 } },
    { type: 'dataset',    name: 'ImageNet-Extended',    attrs: { size_gb: 320,  records: 14000000 } },
    { type: 'dataset',    name: 'TabBench-v2',          attrs: { size_gb: 48,   records: 42000000 } },
    { type: 'dataset',    name: 'Customer-NER-2025',    attrs: { size_gb: 12,   records: 8500000 } },
    { type: 'experiment', name: 'LoRA fine-tune 142',   attrs: { base: 'forge-nlp-v4',   delta_acc: 0.028 } },
    { type: 'experiment', name: 'RLHF alignment 18',    attrs: { base: 'forge-nlp-v5-beta', delta_acc: 0.014 } },
    { type: 'experiment', name: 'Vision backbone 7',    attrs: { base: 'forge-vision-v3', delta_acc: -0.003 } },
    { type: 'experiment', name: 'Quantization INT8 23', attrs: { base: 'forge-tabular-v2', latency_ms: 88 } },
    { type: 'cluster',    name: 'GPU Cluster A H100',   attrs: { gpus: 32,  util: 0.84 } },
    { type: 'cluster',    name: 'GPU Cluster B A100',   attrs: { gpus: 64,  util: 0.71 } },
    { type: 'cluster',    name: 'CPU Inference Farm',   attrs: { cpus: 512, util: 0.58 } },
    { type: 'cluster',    name: 'Spot Training Pool',   attrs: { gpus: 128, util: 0.92 } },
    { type: 'pipeline',   name: 'NLP Ingest Pipeline',  attrs: { status: 'running', lag_min: 4 } },
  ]);

  totals['di_nf'] = seedDistributions(nf, [
    { metric: 'inference_latency', min: 10,   max: 800,  buckets: 80 },
    { metric: 'model_accuracy',    min: 0.60, max: 0.99, buckets: 60 },
    { metric: 'training_time_hrs', min: 0.5,  max: 72,   buckets: 60 },
    { metric: 'gpu_utilization',   min: 0.1,  max: 1.0,  buckets: 50 },
  ]);

  totals['ev_nf'] = seedEvents(nf, [
    { type: 'deployment',   name: 'forge-nlp-v4 to Production',   startedAt: '2025-01-20', endedAt: '2025-01-20', status: 'resolved', severity: 'info',     metadata: { model: 'forge-nlp-v4' } },
    { type: 'training_run', name: 'NLP v5 Beta Training 1',       startedAt: '2025-02-01', endedAt: '2025-02-08', status: 'resolved', severity: 'info',     metadata: { gpu_hours: 1840, cost: 38000 } },
    { type: 'incident',     name: 'GPU OOM in Batch Training',    startedAt: '2025-03-15', endedAt: '2025-03-15', status: 'resolved', severity: 'high',     metadata: { jobs_failed: 12 } },
    { type: 'deployment',   name: 'forge-vision-v3 Update',       startedAt: '2025-04-10', endedAt: '2025-04-10', status: 'resolved', severity: 'info',     metadata: {} },
    { type: 'training_run', name: 'Tabular Model Retraining',     startedAt: '2025-05-05', endedAt: '2025-05-06', status: 'resolved', severity: 'info',     metadata: { gpu_hours: 240, cost: 4800 } },
    { type: 'incident',     name: 'Feature Store Lag Spike',      startedAt: '2025-06-22', endedAt: '2025-06-22', status: 'resolved', severity: 'medium',   metadata: { lag_minutes: 42 } },
    { type: 'experiment',   name: 'LoRA Fine-tune 142',           startedAt: '2025-07-01', endedAt: '2025-07-03', status: 'resolved', severity: 'info',     metadata: { delta_acc: 0.028 } },
    { type: 'deployment',   name: 'forge-nlp-v5-beta to Staging', startedAt: '2025-08-05', endedAt: '2025-08-05', status: 'resolved', severity: 'info',     metadata: {} },
    { type: 'training_run', name: 'Diffusion Model v1 Training',  startedAt: '2025-09-10', endedAt: '2025-09-24', status: 'resolved', severity: 'medium',   metadata: { gpu_hours: 8200, cost: 164000 } },
    { type: 'incident',     name: 'Inference API Timeout Surge',  startedAt: '2025-10-18', endedAt: '2025-10-18', status: 'resolved', severity: 'high',     metadata: { p99_ms: 4200 } },
    { type: 'experiment',   name: 'INT8 Quantization Study 23',   startedAt: '2025-11-01', endedAt: '2025-11-07', status: 'resolved', severity: 'info',     metadata: {} },
    { type: 'deployment',   name: 'forge-tabular-v2 Update',      startedAt: '2025-12-01', endedAt: '2025-12-01', status: 'resolved', severity: 'info',     metadata: {} },
    { type: 'incident',     name: 'Model Registry Disk Full',     startedAt: '2025-12-10', status: 'active', severity: 'critical', metadata: { disk_pct: 98 } },
  ]);

  totals['gm_nf'] = seedGeoMetrics(
    nf,
    ['us-east-1', 'us-west-2', 'eu-west-1', 'ap-southeast-1', 'ap-northeast-1', 'ca-central-1'],
    [
      { name: 'compute_spend', base: 180000, unit: 'USD' },
      { name: 'gpu_hours',     base: 9000,   unit: 'hours' },
    ],
  );

  // ==========================================================================
  // 4. CloudPulse Systems (Product/Ops)
  // ==========================================================================
  const cp = companyIds['cloudpulse-systems'];

  totals['ts_cp'] = seedTimeSeries(cp, [
    { name: 'uptime',         start: 0.9994,    growth: 0.00005, noise: 0.002, unit: 'ratio',  segments: ['us-east', 'us-west', 'eu-west'] },
    { name: 'p99_latency',    start: 145,       growth: -0.015,  noise: 0.07,  unit: 'ms',     segments: ['us-east', 'us-west', 'eu-west'] },
    { name: 'error_rate',     start: 0.0032,    growth: -0.01,   noise: 0.08,  unit: 'ratio',  segments: ['us-east', 'us-west', 'eu-west'] },
    { name: 'requests',       start: 42000000,  growth: 0.04,    noise: 0.06,  unit: 'req/mo', segments: ['us-east', 'us-west', 'eu-west'] },
    { name: 'sla_compliance', start: 0.972,     growth: 0.003,   noise: 0.02,  unit: 'ratio',  segments: ['us-east', 'us-west', 'eu-west'] },
  ]);

  totals['bd_cp'] = seedBreakdowns(cp, [
    {
      dimension: 'incidents_by_severity',
      categories: [
        { name: 'Critical P0',  base:   3 },
        { name: 'High P1',      base:  14 },
        { name: 'Medium P2',    base:  52 },
        { name: 'Low P3',       base: 138 },
        { name: 'Info',         base: 312 },
      ],
    },
    {
      dimension: 'traffic_by_endpoint',
      categories: [
        { name: '/api/metrics',    base: 18200000 },
        { name: '/api/events',     base: 12400000 },
        { name: '/api/logs',       base:  9800000 },
        { name: '/api/alerts',     base:  5100000 },
        { name: '/api/dashboards', base:  3600000 },
        { name: '/health',         base:  8900000 },
      ],
    },
  ]);

  totals['fl_cp'] = seedFlows(cp, 'request_routing', [
    { source: 'Internet',        target: 'CDN',             base: 58000000 },
    { source: 'CDN',             target: 'Load Balancer',   base: 54000000 },
    { source: 'Load Balancer',   target: 'API Gateway',     base: 52000000 },
    { source: 'API Gateway',     target: 'Auth Service',    base: 52000000 },
    { source: 'API Gateway',     target: 'Metrics Service', base: 18000000 },
    { source: 'API Gateway',     target: 'Events Service',  base: 12000000 },
    { source: 'Metrics Service', target: 'TimeSeries DB',   base: 18000000 },
    { source: 'Events Service',  target: 'Event Store',     base: 12000000 },
  ]);

  totals['en_cp'] = seedEntities(cp, [
    { type: 'service',  name: 'Metrics Ingestion API',  attrs: { p99_ms: 82,  rps: 12000, sla: 0.999 } },
    { type: 'service',  name: 'Event Stream Processor', attrs: { p99_ms: 45,  rps: 8000,  sla: 0.999 } },
    { type: 'service',  name: 'Log Aggregator',         attrs: { p99_ms: 120, rps: 6500,  sla: 0.995 } },
    { type: 'service',  name: 'Alert Engine',           attrs: { p99_ms: 35,  rps: 3200,  sla: 0.9999 } },
    { type: 'service',  name: 'Dashboard API',          attrs: { p99_ms: 240, rps: 1800,  sla: 0.99 } },
    { type: 'cluster',  name: 'us-east-1 Primary',      attrs: { nodes: 24, cpu_util: 0.62 } },
    { type: 'cluster',  name: 'us-west-2 Secondary',    attrs: { nodes: 16, cpu_util: 0.48 } },
    { type: 'cluster',  name: 'eu-west-1 Edge',         attrs: { nodes: 12, cpu_util: 0.55 } },
    { type: 'cluster',  name: 'ap-southeast-1 DR',      attrs: { nodes: 8,  cpu_util: 0.32 } },
    { type: 'alert',    name: 'P99 Latency Breach',     attrs: { threshold_ms: 500 } },
    { type: 'alert',    name: 'Error Rate Spike',       attrs: { threshold_pct: 1.0 } },
    { type: 'alert',    name: 'Disk Usage Warning',     attrs: { threshold_pct: 80 } },
    { type: 'alert',    name: 'SLA Breach Risk',        attrs: { threshold_pct: 97 } },
    { type: 'customer', name: 'Acme Corp',              attrs: { tier: 'enterprise', seats: 2400 } },
    { type: 'customer', name: 'TechStartup Inc',        attrs: { tier: 'pro',        seats: 85 } },
    { type: 'customer', name: 'DataCo LLC',             attrs: { tier: 'enterprise', seats: 1200 } },
    { type: 'customer', name: 'FinanceHouse AG',        attrs: { tier: 'enterprise', seats: 3100 } },
    { type: 'customer', name: 'RetailChain Ltd',        attrs: { tier: 'pro',        seats: 420 } },
  ]);

  totals['di_cp'] = seedDistributions(cp, [
    { metric: 'response_time_ms',   min: 5,    max: 2000,  buckets: 80, segments: ['us-east', 'us-west', 'eu-west'] },
    { metric: 'error_code_freq',    min: 0,    max: 500,   buckets: 60 },
    { metric: 'request_size_bytes', min: 128,  max: 65536, buckets: 60 },
    { metric: 'uptime_monthly',     min: 0.99, max: 1.0,   buckets: 50 },
  ]);

  totals['ev_cp'] = seedEvents(cp, [
    { type: 'deployment',  name: 'Metrics API v4.2 Release',    startedAt: '2025-01-15', endedAt: '2025-01-15', status: 'resolved', severity: 'info',     metadata: { version: '4.2.0' } },
    { type: 'incident',    name: 'us-east-1 Partial Outage',    startedAt: '2025-02-08', endedAt: '2025-02-08', status: 'resolved', severity: 'critical', metadata: { downtime_min: 14, affected: 320 } },
    { type: 'maintenance', name: 'DB Index Rebuild',            startedAt: '2025-03-02', endedAt: '2025-03-02', status: 'resolved', severity: 'medium',   metadata: {} },
    { type: 'deployment',  name: 'Alert Engine v2.8 Rollout',  startedAt: '2025-04-20', endedAt: '2025-04-20', status: 'resolved', severity: 'info',     metadata: {} },
    { type: 'incident',    name: 'Log Aggregator Memory Leak',  startedAt: '2025-05-14', endedAt: '2025-05-14', status: 'resolved', severity: 'high',     metadata: { restart_count: 3 } },
    { type: 'maintenance', name: 'eu-west-1 Kernel Patching',  startedAt: '2025-06-07', endedAt: '2025-06-08', status: 'resolved', severity: 'low',      metadata: {} },
    { type: 'deployment',  name: 'Dashboard API v3.1',         startedAt: '2025-07-12', endedAt: '2025-07-12', status: 'resolved', severity: 'info',     metadata: {} },
    { type: 'incident',    name: 'CDN Cache Stampede',         startedAt: '2025-08-22', endedAt: '2025-08-22', status: 'resolved', severity: 'high',     metadata: { p99_spike_ms: 4800 } },
    { type: 'maintenance', name: 'us-west-2 Capacity Expand',  startedAt: '2025-09-01', endedAt: '2025-09-03', status: 'resolved', severity: 'low',      metadata: { nodes_added: 8 } },
    { type: 'deployment',  name: 'Event Stream Processor v1.9',startedAt: '2025-10-08', endedAt: '2025-10-08', status: 'resolved', severity: 'info',     metadata: {} },
    { type: 'incident',    name: 'Alert Storm False Positives', startedAt: '2025-11-03', endedAt: '2025-11-03', status: 'resolved', severity: 'medium',   metadata: { alerts_fired: 1240 } },
    { type: 'deployment',  name: 'Metrics Ingestion v4.5',     startedAt: '2025-12-10', endedAt: '2025-12-10', status: 'resolved', severity: 'info',     metadata: {} },
    { type: 'maintenance', name: 'Year-End Capacity Review',   startedAt: '2025-12-20', endedAt: '2025-12-22', status: 'active',   severity: 'low',      metadata: {} },
  ]);

  totals['gm_cp'] = seedGeoMetrics(
    cp,
    ['us-east-1', 'us-west-2', 'eu-west-1', 'ap-southeast-1', 'ap-northeast-1', 'sa-east-1'],
    [
      { name: 'p99_latency',  base: 145,      unit: 'ms' },
      { name: 'requests',     base: 14000000, unit: 'count' },
      { name: 'error_rate',   base: 0.0028,   unit: 'ratio' },
    ],
  );

  // -- Print summary ----------------------------------------------------------
  let grandTotal = 0;
  for (const v of Object.values(totals)) {
    grandTotal += v;
  }
  console.log('Seed complete. Row counts per table-company key:');
  for (const [k, v] of Object.entries(totals)) {
    console.log(`  ${k}: ${v}`);
  }
  console.log('Grand total (non-company rows):', grandTotal);
});

seed();
db.close();
console.log(`demo.db written to ${DB_PATH}`);
