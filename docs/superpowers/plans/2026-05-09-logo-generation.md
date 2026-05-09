# Logo Generation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Generate Viz-Chat logo variants via OpenRouter image API with a RALPH ratchet loop (generate, assess via Claude vision, refine) producing 3 candidates per variant for user selection.

**Architecture:** A standalone TypeScript script (`scripts/generate-logo.ts`) calls OpenRouter's `gpt-5.4-image-2` for image generation and Anthropic's Claude Sonnet 4.6 for vision-based quality assessment. Each candidate runs a 3-iteration ratchet: generate, assess, append fixes, regenerate. 3 candidates per variant run in parallel; 3 variants (logomark, vertical lockup, horizontal lockup) run sequentially.

**Tech Stack:** TypeScript (ESM), OpenRouter API (fetch), Anthropic SDK (vision), sharp (resize/export)

**Spec:** `docs/superpowers/specs/2026-05-09-viz-chat-logo-design.md`

---

## File Structure

| File | Responsibility |
|------|---------------|
| `scripts/generate-logo.ts` | Main script: CLI entry, variant loop, candidate parallelism, output writing, summary table |
| `scripts/logo/openrouter.ts` | OpenRouter API client: send prompt + modalities, extract image from response, save PNG |
| `scripts/logo/assessor.ts` | Vision assessor: send PNG to Claude Sonnet, parse LQI scores + fixes |
| `scripts/logo/ratchet.ts` | Single-candidate ratchet loop: 3 iterations, monotonic improvement, best-of tracking |
| `scripts/logo/prompts.ts` | Prompt constants: base prompts per variant, assessment rubric prompt, LQI weights |
| `scripts/logo/types.ts` | Shared types: LQI scores, candidate result, generation log |
| `tests/logo-prompts.test.ts` | Tests for prompt assembly and LQI score computation |
| `tests/logo-ratchet.test.ts` | Tests for ratchet logic (best-of selection, regression detection, fix accumulation) |

---

### Task 1: Add sharp dependency and create output directories

**Files:**
- Modify: `package.json`
- Modify: `.gitignore`

- [ ] **Step 1: Install sharp**

```bash
cd /Users/pluto/Documents/Viz-Chat && pnpm add sharp && pnpm add -D @types/sharp
```

- [ ] **Step 2: Add assets/logo/ to .gitignore**

Add these lines to `.gitignore`:

```
assets/logo/candidates/
ratchet-logs/
```

Note: `assets/logo/final/` is intentionally NOT ignored — final picks should be committed.

- [ ] **Step 3: Create output directory structure**

```bash
mkdir -p /Users/pluto/Documents/Viz-Chat/assets/logo/candidates
mkdir -p /Users/pluto/Documents/Viz-Chat/assets/logo/final
```

- [ ] **Step 4: Commit**

```bash
git add package.json pnpm-lock.yaml .gitignore
git commit -m "chore: add sharp dependency for logo generation"
```

---

### Task 2: Define types and prompt constants

**Files:**
- Create: `scripts/logo/types.ts`
- Create: `scripts/logo/prompts.ts`

- [ ] **Step 1: Write types**

Create `scripts/logo/types.ts`:

```typescript
export interface LqiScores {
  Composition: number;
  ColorAccuracy: number;
  ChartClarity: number;
  NeonGlow: number;
  Scalability: number;
  Polish: number;
  fixes: string[];
}

export const LQI_WEIGHTS: Record<keyof Omit<LqiScores, 'fixes'>, number> = {
  Composition: 0.25,
  ColorAccuracy: 0.25,
  ChartClarity: 0.20,
  NeonGlow: 0.15,
  Scalability: 0.10,
  Polish: 0.05,
};

export function computeLqi(scores: LqiScores): number {
  let total = 0;
  for (const [key, weight] of Object.entries(LQI_WEIGHTS)) {
    total += weight * (scores[key as keyof typeof LQI_WEIGHTS] ?? 0);
  }
  return total;
}

export interface IterationResult {
  iteration: number;
  lqi: number;
  scores: LqiScores;
  imagePath: string;
  prompt: string;
  elapsedMs: number;
}

export interface CandidateResult {
  variant: VariantId;
  candidateIndex: number;
  iterations: IterationResult[];
  bestIteration: number;
  bestLqi: number;
  bestImagePath: string;
}

export interface GenerationLog {
  timestamp: string;
  model: string;
  variants: CandidateResult[];
  totalElapsedMs: number;
  totalApiCalls: number;
}

export type VariantId = 'A' | 'B-vert' | 'B-horiz';

export interface VariantConfig {
  id: VariantId;
  label: string;
  aspectHint: string;
  promptSuffix: string;
}
```

- [ ] **Step 2: Write prompt constants**

Create `scripts/logo/prompts.ts`:

```typescript
import type { VariantConfig } from './types.js';

const BASE_PROMPT = `Professional logo for "Viz-Chat" data viz chat app. Cyberpunk neon aesthetic. Top third: vertical cascading matrix ASCII rain in glowing #00FF41 green, glyphs dissolving into geometric particles at the dissolution boundary. Bottom two-thirds: 2x2 isometric 3D arrangement of four small charts on a dark floor plane. Top-left: glowing cyan #00E5FF 3D line chart. Top-right: amber #FFB627 and green isometric bullet chart. Bottom-right: magenta #FF2EC4 to violet #7B2FFF 3D sunburst with extruded concentric rings. Bottom-left: isometric GitHub-style heatmap grid with varying square heights in green #00FF41 tones. Background #0A0E12, soft neon underglow, sharp geometric edges, high fidelity, vector style, balanced composition, centered`;

export const VARIANTS: VariantConfig[] = [
  {
    id: 'A',
    label: 'Logomark (1:1)',
    aspectHint: '1:1 square',
    promptSuffix: ', 1:1 square, 4K.',
  },
  {
    id: 'B-vert',
    label: 'Lockup Vertical (4:5)',
    aspectHint: '4:5 vertical',
    promptSuffix: `. Below the logomark, centered wordmark "Viz-Chat" in monospace font (JetBrains Mono style), weight 600, white #FFFFFF with subtle green glow, tracking +20. Gap between logo and text equals 0.6x logomark height. Aspect ratio 4:5 vertical, 4K.`,
  },
  {
    id: 'B-horiz',
    label: 'Lockup Horizontal (16:9)',
    aspectHint: '16:9 horizontal',
    promptSuffix: `. To the right of the logomark, wordmark "Viz-Chat" in monospace font (JetBrains Mono style), weight 600, white #FFFFFF with subtle green glow, tracking +20. Wordmark cap-height approximately 22% of logomark height. Aspect ratio 16:9 horizontal, 4K.`,
  },
];

export function buildGenerationPrompt(variant: VariantConfig, fixes?: string[]): string {
  let prompt = BASE_PROMPT + variant.promptSuffix;
  if (fixes && fixes.length > 0) {
    prompt += `\n\nIMPROVEMENTS REQUIRED from previous iteration:\n${fixes.map((f, i) => `${i + 1}. ${f}`).join('\n')}`;
  }
  return prompt;
}

export const ASSESSMENT_PROMPT = `You are evaluating a logo for "Viz-Chat", a cyberpunk-themed data visualization app.

Score on 6 pillars (0.0 to 1.0 each):

Composition (0.25): Matrix ASCII rain in top third dissolving into 2x2 isometric chart grid in bottom two-thirds. Clear dissolution boundary.
Color Accuracy (0.25): Matrix green #00FF41, cyan line chart #00E5FF, magenta sunburst #FF2EC4, violet outer #7B2FFF, amber bullet #FFB627, dark background #0A0E12.
Chart Clarity (0.20): Four distinct chart types identifiable — line ribbon, bullet bar, sunburst rings, heatmap grid. Isometric 30-degree tilt.
Neon Glow (0.15): Bloom/glow halos around elements, neon underglow on chart platforms, cyberpunk atmosphere.
Scalability (0.10): Would charts remain distinguishable at 128px? Are shapes clean enough for small sizes?
Polish (0.05): Sharp geometric edges, no artifacts, no text rendering issues, professional finish.

Respond with ONLY this JSON:
{"Composition": <number>, "ColorAccuracy": <number>, "ChartClarity": <number>, "NeonGlow": <number>, "Scalability": <number>, "Polish": <number>, "fixes": ["<specific fix 1>", "<specific fix 2>"]}`;
```

- [ ] **Step 3: Commit**

```bash
git add scripts/logo/types.ts scripts/logo/prompts.ts
git commit -m "feat: add logo types and prompt constants"
```

---

### Task 3: Write tests for types and prompts

**Files:**
- Create: `tests/logo-prompts.test.ts`

- [ ] **Step 1: Write the tests**

Create `tests/logo-prompts.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { computeLqi, LQI_WEIGHTS } from '../scripts/logo/types.js';
import { VARIANTS, buildGenerationPrompt, ASSESSMENT_PROMPT } from '../scripts/logo/prompts.js';

describe('LQI computation', () => {
  it('perfect scores produce 1.0', () => {
    const scores = {
      Composition: 1, ColorAccuracy: 1, ChartClarity: 1,
      NeonGlow: 1, Scalability: 1, Polish: 1, fixes: [],
    };
    expect(computeLqi(scores)).toBeCloseTo(1.0, 5);
  });

  it('zero scores produce 0.0', () => {
    const scores = {
      Composition: 0, ColorAccuracy: 0, ChartClarity: 0,
      NeonGlow: 0, Scalability: 0, Polish: 0, fixes: [],
    };
    expect(computeLqi(scores)).toBe(0);
  });

  it('weights sum to 1.0', () => {
    const sum = Object.values(LQI_WEIGHTS).reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1.0, 5);
  });

  it('partial scores compute correctly', () => {
    const scores = {
      Composition: 0.8, ColorAccuracy: 0.6, ChartClarity: 0.7,
      NeonGlow: 0.5, Scalability: 0.9, Polish: 0.4, fixes: [],
    };
    const expected = 0.25*0.8 + 0.25*0.6 + 0.20*0.7 + 0.15*0.5 + 0.10*0.9 + 0.05*0.4;
    expect(computeLqi(scores)).toBeCloseTo(expected, 5);
  });
});

describe('Prompt construction', () => {
  it('all 3 variants defined', () => {
    expect(VARIANTS).toHaveLength(3);
    expect(VARIANTS.map(v => v.id)).toEqual(['A', 'B-vert', 'B-horiz']);
  });

  it('base prompt includes key color hex values', () => {
    const prompt = buildGenerationPrompt(VARIANTS[0]);
    expect(prompt).toContain('#00FF41');
    expect(prompt).toContain('#00E5FF');
    expect(prompt).toContain('#FF2EC4');
    expect(prompt).toContain('#7B2FFF');
    expect(prompt).toContain('#FFB627');
    expect(prompt).toContain('#0A0E12');
  });

  it('logomark variant ends with 1:1 square', () => {
    const prompt = buildGenerationPrompt(VARIANTS[0]);
    expect(prompt).toContain('1:1 square');
    expect(prompt).not.toContain('Viz-Chat');
  });

  it('vertical lockup includes wordmark and 4:5', () => {
    const prompt = buildGenerationPrompt(VARIANTS[1]);
    expect(prompt).toContain('Viz-Chat');
    expect(prompt).toContain('4:5 vertical');
    expect(prompt).toContain('JetBrains Mono');
  });

  it('horizontal lockup includes wordmark and 16:9', () => {
    const prompt = buildGenerationPrompt(VARIANTS[2]);
    expect(prompt).toContain('Viz-Chat');
    expect(prompt).toContain('16:9 horizontal');
  });

  it('fixes are appended to prompt', () => {
    const prompt = buildGenerationPrompt(VARIANTS[0], ['Make background darker', 'Add more glow']);
    expect(prompt).toContain('IMPROVEMENTS REQUIRED');
    expect(prompt).toContain('1. Make background darker');
    expect(prompt).toContain('2. Add more glow');
  });

  it('no fixes means no suffix appended', () => {
    const prompt = buildGenerationPrompt(VARIANTS[0]);
    expect(prompt).not.toContain('IMPROVEMENTS REQUIRED');
    const promptEmptyFixes = buildGenerationPrompt(VARIANTS[0], []);
    expect(promptEmptyFixes).not.toContain('IMPROVEMENTS REQUIRED');
  });

  it('assessment prompt includes all 6 pillar names', () => {
    expect(ASSESSMENT_PROMPT).toContain('Composition');
    expect(ASSESSMENT_PROMPT).toContain('Color Accuracy');
    expect(ASSESSMENT_PROMPT).toContain('Chart Clarity');
    expect(ASSESSMENT_PROMPT).toContain('Neon Glow');
    expect(ASSESSMENT_PROMPT).toContain('Scalability');
    expect(ASSESSMENT_PROMPT).toContain('Polish');
  });
});
```

- [ ] **Step 2: Run tests to verify they pass**

```bash
cd /Users/pluto/Documents/Viz-Chat && npx vitest run tests/logo-prompts.test.ts
```

Expected: all tests pass.

- [ ] **Step 3: Commit**

```bash
git add tests/logo-prompts.test.ts
git commit -m "test: add LQI computation and prompt construction tests"
```

---

### Task 4: Implement OpenRouter client

**Files:**
- Create: `scripts/logo/openrouter.ts`

- [ ] **Step 1: Write the OpenRouter client**

Create `scripts/logo/openrouter.ts`:

```typescript
import { readFileSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const MODEL_ID = 'openai/gpt-5.4-image-2';

export function loadApiKey(): string {
  const configPath = join(homedir(), '.dakka', 'config.json');
  const cfg = JSON.parse(readFileSync(configPath, 'utf8'));
  const key = cfg?.ai_services?.openrouter_api_key;
  if (!key) throw new Error('No openrouter_api_key in ~/.dakka/config.json');
  return key;
}

interface GenerateImageResult {
  imageBuf: Buffer;
  elapsedMs: number;
}

export async function generateImage(
  apiKey: string,
  prompt: string,
  aspectHint: string,
): Promise<GenerateImageResult> {
  const fullPrompt = `${prompt}\n\nOutput image aspect ratio: ${aspectHint}.`;

  const body = {
    model: MODEL_ID,
    modalities: ['image', 'text'],
    messages: [{
      role: 'user',
      content: [{ type: 'text', text: fullPrompt }],
    }],
  };

  const t0 = Date.now();
  const resp = await fetch(OPENROUTER_URL, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  const elapsedMs = Date.now() - t0;

  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`OpenRouter ${resp.status}: ${text.slice(0, 500)}`);
  }

  const data = await resp.json();
  const msg = data.choices?.[0]?.message;
  if (!msg) throw new Error('No message in OpenRouter response');

  const imageUrl = extractImageUrl(msg);
  if (!imageUrl) throw new Error(`No image in response. Keys: ${Object.keys(msg).join(', ')}`);

  const imageBuf = await fetchImageBuffer(imageUrl);
  return { imageBuf, elapsedMs };
}

function extractImageUrl(msg: Record<string, unknown>): string | null {
  const images = msg.images as Array<Record<string, unknown>> | undefined;
  if (images?.length) {
    const entry = images[0];
    const nested = entry.image_url as Record<string, string> | undefined;
    return nested?.url ?? (entry.url as string) ?? null;
  }
  const content = msg.content;
  if (Array.isArray(content)) {
    for (const part of content) {
      if (part.type === 'image_url') {
        return part.image_url?.url ?? null;
      }
    }
  }
  return null;
}

async function fetchImageBuffer(url: string): Promise<Buffer> {
  if (url.startsWith('data:')) {
    const match = url.match(/^data:image\/[^;]+;base64,(.+)$/);
    if (!match) throw new Error('Invalid data URL');
    return Buffer.from(match[1], 'base64');
  }
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`Image fetch failed: ${resp.status}`);
  return Buffer.from(await resp.arrayBuffer());
}

export function saveImage(buf: Buffer, path: string): void {
  writeFileSync(path, buf);
}
```

- [ ] **Step 2: Commit**

```bash
git add scripts/logo/openrouter.ts
git commit -m "feat: add OpenRouter image generation client"
```

---

### Task 5: Implement vision assessor

**Files:**
- Create: `scripts/logo/assessor.ts`

- [ ] **Step 1: Write the assessor**

Create `scripts/logo/assessor.ts`:

```typescript
import Anthropic from '@anthropic-ai/sdk';
import { readFileSync } from 'fs';
import type { LqiScores } from './types.js';
import { ASSESSMENT_PROMPT } from './prompts.js';

const client = new Anthropic();

export async function assessLogo(imagePath: string): Promise<LqiScores> {
  const imageData = readFileSync(imagePath).toString('base64');
  const mediaType = imagePath.endsWith('.jpg') || imagePath.endsWith('.jpeg')
    ? 'image/jpeg' : 'image/png';

  const response = await client.messages.create({
    model: 'claude-sonnet-4-20250514',
    max_tokens: 1024,
    messages: [{
      role: 'user',
      content: [
        {
          type: 'image',
          source: { type: 'base64', media_type: mediaType, data: imageData },
        },
        { type: 'text', text: ASSESSMENT_PROMPT },
      ],
    }],
  });

  const text = response.content[0].type === 'text' ? response.content[0].text : '{}';
  return parseLqiResponse(text);
}

function parseLqiResponse(text: string): LqiScores {
  const clean = text.replace(/```(?:json)?\n?/g, '').replace(/\n?```$/g, '').trim();

  const clamp = (v: unknown): number => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return 0.3;
    return Math.min(1, Math.max(0, v));
  };

  try {
    const parsed = JSON.parse(clean);
    return {
      Composition: clamp(parsed.Composition),
      ColorAccuracy: clamp(parsed.ColorAccuracy),
      ChartClarity: clamp(parsed.ChartClarity),
      NeonGlow: clamp(parsed.NeonGlow),
      Scalability: clamp(parsed.Scalability),
      Polish: clamp(parsed.Polish),
      fixes: Array.isArray(parsed.fixes)
        ? parsed.fixes.filter((f: unknown) => typeof f === 'string')
        : [],
    };
  } catch {
    return {
      Composition: 0.3, ColorAccuracy: 0.3, ChartClarity: 0.3,
      NeonGlow: 0.3, Scalability: 0.3, Polish: 0.3,
      fixes: ['assessment parse error'],
    };
  }
}
```

- [ ] **Step 2: Commit**

```bash
git add scripts/logo/assessor.ts
git commit -m "feat: add Claude vision logo assessor"
```

---

### Task 6: Implement ratchet loop

**Files:**
- Create: `scripts/logo/ratchet.ts`
- Create: `tests/logo-ratchet.test.ts`

- [ ] **Step 1: Write ratchet tests**

Create `tests/logo-ratchet.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { selectBest, shouldKeep } from '../scripts/logo/ratchet.js';
import type { IterationResult } from '../scripts/logo/types.js';

const makeIter = (iteration: number, lqi: number): IterationResult => ({
  iteration,
  lqi,
  scores: {
    Composition: lqi, ColorAccuracy: lqi, ChartClarity: lqi,
    NeonGlow: lqi, Scalability: lqi, Polish: lqi, fixes: [],
  },
  imagePath: `/tmp/iter-${iteration}.png`,
  prompt: 'test',
  elapsedMs: 1000,
});

describe('selectBest', () => {
  it('returns iteration with highest LQI', () => {
    const iters = [makeIter(0, 0.5), makeIter(1, 0.8), makeIter(2, 0.6)];
    const best = selectBest(iters);
    expect(best.iteration).toBe(1);
    expect(best.lqi).toBe(0.8);
  });

  it('returns first on tie', () => {
    const iters = [makeIter(0, 0.7), makeIter(1, 0.7)];
    const best = selectBest(iters);
    expect(best.iteration).toBe(0);
  });

  it('handles single iteration', () => {
    const best = selectBest([makeIter(0, 0.5)]);
    expect(best.iteration).toBe(0);
  });
});

describe('shouldKeep', () => {
  it('keeps when new LQI is higher', () => {
    expect(shouldKeep(0.7, 0.5)).toBe(true);
  });

  it('rejects when new LQI is lower', () => {
    expect(shouldKeep(0.4, 0.5)).toBe(false);
  });

  it('keeps on equal (not strictly worse)', () => {
    expect(shouldKeep(0.5, 0.5)).toBe(true);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
cd /Users/pluto/Documents/Viz-Chat && npx vitest run tests/logo-ratchet.test.ts
```

Expected: FAIL — `selectBest` and `shouldKeep` not defined.

- [ ] **Step 3: Write the ratchet module**

Create `scripts/logo/ratchet.ts`:

```typescript
import { mkdirSync, copyFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import type { VariantConfig, IterationResult, CandidateResult } from './types.js';
import { computeLqi } from './types.js';
import { buildGenerationPrompt } from './prompts.js';
import { generateImage, saveImage } from './openrouter.js';
import { assessLogo } from './assessor.js';

const MAX_ITERATIONS = 3;
const CONVERGENCE_LQI = 0.80;

export function selectBest(iterations: IterationResult[]): IterationResult {
  return iterations.reduce((best, cur) => cur.lqi > best.lqi ? cur : best);
}

export function shouldKeep(newLqi: number, bestLqi: number): boolean {
  return newLqi >= bestLqi;
}

export async function runCandidateRatchet(
  apiKey: string,
  variant: VariantConfig,
  candidateIndex: number,
  outDir: string,
): Promise<CandidateResult> {
  const candidateDir = join(outDir, `${variant.id}-${candidateIndex}`);
  mkdirSync(candidateDir, { recursive: true });

  const iterations: IterationResult[] = [];
  let accumulatedFixes: string[] = [];

  for (let iter = 0; iter < MAX_ITERATIONS; iter++) {
    const prompt = buildGenerationPrompt(variant, iter === 0 ? undefined : accumulatedFixes);
    const imagePath = join(candidateDir, `iter-${iter}.png`);

    console.log(`  [${variant.id}-${candidateIndex}] iter ${iter}: generating...`);
    const { imageBuf, elapsedMs } = await generateImage(apiKey, prompt, variant.aspectHint);
    saveImage(imageBuf, imagePath);

    console.log(`  [${variant.id}-${candidateIndex}] iter ${iter}: assessing...`);
    const scores = await assessLogo(imagePath);
    const lqi = computeLqi(scores);

    const result: IterationResult = {
      iteration: iter,
      lqi,
      scores,
      imagePath,
      prompt,
      elapsedMs,
    };
    iterations.push(result);

    const pillars = `C=${scores.Composition.toFixed(2)} Col=${scores.ColorAccuracy.toFixed(2)} Ch=${scores.ChartClarity.toFixed(2)} G=${scores.NeonGlow.toFixed(2)} S=${scores.Scalability.toFixed(2)} P=${scores.Polish.toFixed(2)}`;
    console.log(`  [${variant.id}-${candidateIndex}] iter ${iter}: LQI=${lqi.toFixed(3)} [${pillars}]`);

    if (lqi >= CONVERGENCE_LQI) {
      console.log(`  [${variant.id}-${candidateIndex}] CONVERGED at iter ${iter}`);
      break;
    }

    const best = selectBest(iterations);
    if (!shouldKeep(lqi, best.lqi) && iter > 0) {
      console.log(`  [${variant.id}-${candidateIndex}] iter ${iter}: regression (${lqi.toFixed(3)} < ${best.lqi.toFixed(3)}), carrying forward best fixes`);
      accumulatedFixes = [...best.scores.fixes, ...scores.fixes.filter(f => !best.scores.fixes.includes(f))];
    } else {
      accumulatedFixes = scores.fixes;
    }
  }

  const best = selectBest(iterations);
  const bestPath = join(candidateDir, 'best.png');
  copyFileSync(best.imagePath, bestPath);

  writeFileSync(
    join(candidateDir, 'scores.json'),
    JSON.stringify({ bestIteration: best.iteration, bestLqi: best.lqi, iterations }, null, 2) + '\n',
  );

  return {
    variant: variant.id,
    candidateIndex,
    iterations,
    bestIteration: best.iteration,
    bestLqi: best.lqi,
    bestImagePath: bestPath,
  };
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
cd /Users/pluto/Documents/Viz-Chat && npx vitest run tests/logo-ratchet.test.ts
```

Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add scripts/logo/ratchet.ts tests/logo-ratchet.test.ts
git commit -m "feat: add logo ratchet loop with best-of selection"
```

---

### Task 7: Implement main script

**Files:**
- Create: `scripts/generate-logo.ts`
- Modify: `package.json`

- [ ] **Step 1: Write the main script**

Create `scripts/generate-logo.ts`:

```typescript
import { mkdirSync, writeFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import type { CandidateResult, GenerationLog } from './logo/types.js';
import { VARIANTS } from './logo/prompts.js';
import { loadApiKey } from './logo/openrouter.js';
import { runCandidateRatchet } from './logo/ratchet.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(__dirname, '..', 'assets', 'logo', 'candidates');
const CANDIDATES_PER_VARIANT = 3;

async function main() {
  console.log('╔═══════════════════════════════════════════════════╗');
  console.log('║  Viz-Chat Logo Generator — RALPH Ratchet Loop     ║');
  console.log('║  3 variants × 3 candidates × 3 iterations         ║');
  console.log('╚═══════════════════════════════════════════════════╝\n');

  const apiKey = loadApiKey();
  mkdirSync(OUT_DIR, { recursive: true });

  const t0 = Date.now();
  const allResults: CandidateResult[] = [];
  let totalApiCalls = 0;

  for (const variant of VARIANTS) {
    console.log(`\n── ${variant.label} ──────────────────────────────────────`);

    const candidates = Array.from({ length: CANDIDATES_PER_VARIANT }, (_, i) => i + 1);
    const results = await Promise.all(
      candidates.map(i => runCandidateRatchet(apiKey, variant, i, OUT_DIR)),
    );

    for (const r of results) {
      allResults.push(r);
      totalApiCalls += r.iterations.length * 2;
    }

    const best = results.reduce((a, b) => a.bestLqi > b.bestLqi ? a : b);
    console.log(`  Best for ${variant.id}: candidate ${best.candidateIndex}, LQI=${best.bestLqi.toFixed(3)}`);
  }

  const totalElapsedMs = Date.now() - t0;

  const log: GenerationLog = {
    timestamp: new Date().toISOString(),
    model: 'openai/gpt-5.4-image-2',
    variants: allResults,
    totalElapsedMs,
    totalApiCalls,
  };
  writeFileSync(
    join(OUT_DIR, '..', 'generation.json'),
    JSON.stringify(log, null, 2) + '\n',
  );

  console.log('\n╔═══════════════════════════════════════════════════╗');
  console.log('║  GENERATION COMPLETE                               ║');
  console.log('╚═══════════════════════════════════════════════════╝');
  console.log(`  Total time: ${(totalElapsedMs / 1000).toFixed(0)}s`);
  console.log(`  API calls:  ${totalApiCalls}`);
  console.log(`  Output:     ${OUT_DIR}`);
  console.log('\n  RESULTS:');

  for (const r of allResults) {
    const bar = '█'.repeat(Math.round(r.bestLqi * 20)).padEnd(20, '░');
    console.log(`    ${bar} ${r.bestLqi.toFixed(3)} ${r.variant}-${r.candidateIndex} (iter ${r.bestIteration})`);
  }

  console.log(`\n  → Review candidates in: ${OUT_DIR}`);
}

main().catch(err => {
  console.error('Logo generation failed:', err);
  process.exit(1);
});
```

- [ ] **Step 2: Add npm script**

In `package.json`, add to `"scripts"`:

```json
"generate-logo": "tsx --env-file .env scripts/generate-logo.ts"
```

- [ ] **Step 3: Commit**

```bash
git add scripts/generate-logo.ts package.json
git commit -m "feat: add logo generation main script with parallel candidates"
```

---

### Task 8: Implement post-generation resizer

**Files:**
- Create: `scripts/logo/resize.ts`

- [ ] **Step 1: Write the resize utility**

Create `scripts/logo/resize.ts`:

```typescript
import sharp from 'sharp';
import { mkdirSync, copyFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const FINAL_DIR = join(__dirname, '..', '..', 'assets', 'logo', 'final');

const LOGOMARK_SIZES = [1024, 512, 128, 32];

export async function resizeLogomark(sourcePath: string): Promise<void> {
  mkdirSync(FINAL_DIR, { recursive: true });

  for (const size of LOGOMARK_SIZES) {
    const suffix = size === 32 ? 'favicon' : 'logomark';
    const outPath = join(FINAL_DIR, `${suffix}-${size}.png`);
    await sharp(sourcePath)
      .resize(size, size, { fit: 'contain', background: { r: 10, g: 14, b: 18, alpha: 1 } })
      .png()
      .toFile(outPath);
    console.log(`  Saved ${outPath} (${size}x${size})`);
  }
}

export async function resizeLockup(
  sourcePath: string,
  variant: 'vertical' | 'horizontal',
): Promise<void> {
  mkdirSync(FINAL_DIR, { recursive: true });
  const outPath = join(FINAL_DIR, `lockup-${variant}.png`);
  copyFileSync(sourcePath, outPath);
  console.log(`  Saved ${outPath}`);
}

export async function generateLightMode(sourcePath: string, outputName: string): Promise<void> {
  mkdirSync(FINAL_DIR, { recursive: true });
  const outPath = join(FINAL_DIR, `${outputName}-light.png`);
  await sharp(sourcePath)
    .flatten({ background: { r: 245, g: 247, b: 250 } })
    .modulate({ brightness: 1.1, saturation: 0.6 })
    .png()
    .toFile(outPath);
  console.log(`  Saved ${outPath} (light mode)`);
}

if (process.argv[1] && process.argv[1].includes('resize.ts')) {
  const [, , sourcePath, variant] = process.argv;
  if (!sourcePath) {
    console.error('Usage: tsx scripts/logo/resize.ts <source.png> [vertical|horizontal|logomark]');
    process.exit(1);
  }

  (async () => {
    if (variant === 'vertical' || variant === 'horizontal') {
      await resizeLockup(sourcePath, variant);
    } else {
      await resizeLogomark(sourcePath);
    }
    await generateLightMode(sourcePath, variant ?? 'logomark');
    console.log('\nDone! Check assets/logo/final/');
  })().catch(err => {
    console.error('Resize failed:', err);
    process.exit(1);
  });
}
```

- [ ] **Step 2: Commit**

```bash
git add scripts/logo/resize.ts
git commit -m "feat: add post-generation resize and light-mode utilities"
```

---

### Task 9: Verify and include scripts/ in tsconfig

**Files:**
- Modify: `tsconfig.server.json` (if needed)

- [ ] **Step 1: Run full test suite**

```bash
cd /Users/pluto/Documents/Viz-Chat && npx vitest run
```

Expected: all existing tests pass, both new test files pass.

- [ ] **Step 2: Verify TypeScript compilation**

```bash
cd /Users/pluto/Documents/Viz-Chat && npx tsc --noEmit -p tsconfig.server.json
```

If `scripts/` is not in tsconfig.server.json `include`, update it:

```json
"include": ["server", "data", "tests", "scripts"]
```

- [ ] **Step 3: Commit if tsconfig changed**

```bash
git add tsconfig.server.json
git commit -m "chore: include scripts/ in server tsconfig"
```

---

### Task 10: Run the generator end-to-end

**Files:** none (execution only)

- [ ] **Step 1: Run the generator**

```bash
cd /Users/pluto/Documents/Viz-Chat && pnpm run generate-logo
```

Expected: generates 9 candidates across 3 variants, prints LQI scores, saves to `assets/logo/candidates/`, writes `generation.json`.

- [ ] **Step 2: Verify output structure**

```bash
ls -la /Users/pluto/Documents/Viz-Chat/assets/logo/candidates/
```

Expected: `A-1/`, `A-2/`, `A-3/`, `B-vert-1/`, `B-vert-2/`, `B-vert-3/`, `B-horiz-1/`, `B-horiz-2/`, `B-horiz-3/`, each with `iter-*.png`, `best.png`, `scores.json`.

- [ ] **Step 3: Review and pick winners**

Open the `best.png` files. Note which candidate index won for each variant.

- [ ] **Step 4: Resize winners**

Replace `<N>` with the winning candidate index:

```bash
cd /Users/pluto/Documents/Viz-Chat
tsx scripts/logo/resize.ts assets/logo/candidates/A-<N>/best.png logomark
tsx scripts/logo/resize.ts assets/logo/candidates/B-vert-<N>/best.png vertical
tsx scripts/logo/resize.ts assets/logo/candidates/B-horiz-<N>/best.png horizontal
```

- [ ] **Step 5: Commit final assets**

```bash
git add assets/logo/final/
git commit -m "feat: add Viz-Chat logo assets (logomark + lockups + favicon)"
```
