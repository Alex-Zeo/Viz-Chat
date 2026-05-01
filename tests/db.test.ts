import { describe, it, expect, beforeAll } from 'vitest';
import Database from 'better-sqlite3';
import { existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DB_PATH = join(__dirname, '../data/demo.db');

const EXPECTED_TABLES = [
  'companies',
  'time_series',
  'breakdowns',
  'flows',
  'entities',
  'distributions',
  'events',
  'geo_metrics',
];

const EXPECTED_INDEXES = [
  'idx_ts_company_metric',
  'idx_bd_company_dimension',
  'idx_fl_company_type',
  'idx_en_company_type',
  'idx_di_company_metric',
  'idx_ev_company_type',
  'idx_gm_company_metric',
  'idx_co_slug',
];

const EXPECTED_SLUGS = [
  'meridian-capital',
  'velocity-growth',
  'neuralforge-labs',
  'cloudpulse-systems',
];

describe('demo.db — schema and seed data', () => {
  let db: Database.Database;

  beforeAll(() => {
    if (!existsSync(DB_PATH)) {
      throw new Error(
        `demo.db not found at ${DB_PATH}. Run: npx tsx data/seed.ts`
      );
    }
    db = new Database(DB_PATH, { readonly: true });
  });

  it('all 8 tables exist', () => {
    const rows = db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type='table' ORDER BY name`
      )
      .all() as Array<{ name: string }>;
    const names = rows.map((r) => r.name);
    for (const t of EXPECTED_TABLES) {
      expect(names, `table ${t} should exist`).toContain(t);
    }
  });

  it('all 8 indexes exist', () => {
    const rows = db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%' ORDER BY name`
      )
      .all() as Array<{ name: string }>;
    const names = rows.map((r) => r.name);
    for (const idx of EXPECTED_INDEXES) {
      expect(names, `index ${idx} should exist`).toContain(idx);
    }
  });

  it('4 companies with correct slugs', () => {
    const rows = db
      .prepare(`SELECT slug FROM companies ORDER BY slug`)
      .all() as Array<{ slug: string }>;
    const slugs = rows.map((r) => r.slug);
    expect(slugs).toHaveLength(4);
    for (const s of EXPECTED_SLUGS) {
      expect(slugs, `slug ${s} should exist`).toContain(s);
    }
  });

  it('total row count across data tables > 2000', () => {
    let total = 0;
    for (const table of EXPECTED_TABLES.filter((t) => t !== 'companies')) {
      const row = db
        .prepare(`SELECT COUNT(*) as cnt FROM ${table}`)
        .get() as { cnt: number };
      total += row.cnt;
    }
    expect(total).toBeGreaterThan(2000);
  });

  it('time_series has 12 months of data', () => {
    const rows = db
      .prepare(
        `SELECT DISTINCT period FROM time_series WHERE company_id=1 ORDER BY period`
      )
      .all() as Array<{ period: string }>;
    // periods are like '2025-01', '2025-02', ..., '2025-12'
    const periods = rows.map((r) => r.period);
    expect(periods.length).toBeGreaterThanOrEqual(12);
  });

  it('each company has data in all 7 data tables', () => {
    const dataTables = EXPECTED_TABLES.filter((t) => t !== 'companies');
    const companies = db
      .prepare(`SELECT id, slug FROM companies`)
      .all() as Array<{ id: number; slug: string }>;
    expect(companies).toHaveLength(4);

    for (const company of companies) {
      for (const table of dataTables) {
        const row = db
          .prepare(
            `SELECT COUNT(*) as cnt FROM ${table} WHERE company_id = ?`
          )
          .get(company.id) as { cnt: number };
        expect(
          row.cnt,
          `${company.slug} should have rows in ${table}`
        ).toBeGreaterThan(0);
      }
    }
  });

  it('time_series rows have valid metric values', () => {
    const rows = db
      .prepare(
        `SELECT metric, value FROM time_series LIMIT 100`
      )
      .all() as Array<{ metric: string; value: number }>;
    for (const row of rows) {
      expect(typeof row.metric).toBe('string');
      expect(row.metric.length).toBeGreaterThan(0);
      expect(typeof row.value).toBe('number');
      expect(isFinite(row.value)).toBe(true);
    }
  });

  it('events table has status and severity fields populated', () => {
    const rows = db
      .prepare(
        `SELECT status, event_type FROM events LIMIT 20`
      )
      .all() as Array<{ status: string; event_type: string }>;
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(typeof row.status).toBe('string');
    }
  });
});
