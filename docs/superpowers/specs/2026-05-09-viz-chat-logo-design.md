# Viz-Chat Logo Generation Spec

## Overview

Generate the Viz-Chat logo using OpenRouter's `openai/gpt-5.4-image-2` model with a RALPH ratchet loop (generate → assess → refine, monotonic improvement). 3 candidates per deliverable variant, each refined over 3 iterations. User picks the winner.

## API Configuration

- **Endpoint:** `https://openrouter.ai/api/v1/chat/completions`
- **Model:** `openai/gpt-5.4-image-2`
- **Key source:** `~/.dakka/config.json` → `ai_services.openrouter_api_key`
- **Modalities:** `["image", "text"]`

## Color Palette (from logo spec)

| Role | Hex | Usage |
|------|-----|-------|
| Matrix green primary | #00FF41 | ASCII rain, heatmap base |
| Matrix green deep | #008F11 | Shadows, dim glyphs |
| Neon cyan | #00E5FF | Line chart |
| Electric magenta | #FF2EC4 | Sunburst inner |
| Violet | #7B2FFF | Sunburst outer |
| Amber accent | #FFB627 | Bullet chart target |
| Background | #0A0E12 | Near-black, slight blue tint |
| Glow halo | rgba(0,255,65,0.35) | Bloom layer |

## Typography (lockup variants only)

- Wordmark: "Viz-Chat"
- Font: JetBrains Mono or Geist Mono, weight 600, +20 tracking
- Color: #FFFFFF with subtle green glow
- Spacing: centered below logomark (vertical) or right of logomark (horizontal), gap = 0.6x logomark height

## Composition

- **Top third:** Vertical streams of green ASCII glyphs (0/1, katakana, brackets, pipes, percent signs). Density highest at top, thinning downward. Glyphs at dissolution boundary fragment into geometric primitives.
- **Bottom two-thirds:** 2x2 isometric grid of charts on a subtle floor plane, ~30 degree isometric tilt. Each chart on its own platform with soft neon underglow.

### Quadrant Layout (clockwise from top-left)

1. **Line chart** (top-left): 3D ribbon tracing peaks/valleys, neon cyan, faint gridlines
2. **Bullet chart** (top-right): horizontal isometric bar, target marker, qualitative bands green to amber
3. **Sunburst** (bottom-right): concentric radial rings, magenta-to-violet gradient, slight Z-axis extrusion
4. **GitHub heatmap** (bottom-left): isometric grid of squares, varying heights and green intensities

## Deliverable Matrix

| Variant | Aspect | Output Sizes | Candidates | API Calls (gen+assess) |
|---------|--------|-------------|------------|----------------------|
| A — Logomark only | 1:1 | 1024, 512, 128, 32px | 3 | 18 |
| B — Lockup vertical | 4:5 | 1024x1280 | 3 | 18 |
| B — Lockup horizontal | 16:9 | 1920x1080 | 3 | 18 |
| **Total** | | | **9** | **~54** |

### Variant A: Logomark

- Aspect: 1:1 square
- Exports: 1024, 512, 128px; simplified 32px favicon (heatmap collapses to single tile, charts to silhouettes)
- Safe zone: 12% padding around composition

### Variant B: Lockup

- Vertical (4:5): wordmark below logomark
- Horizontal (16:9): wordmark right of logomark
- Wordmark cap-height approximately 22% of logomark height

## RALPH Ratchet Loop

Per variant, per candidate:

```
iter_0: generate(base_prompt) → assess(rubric) → score
iter_1: generate(base_prompt + fixes) → assess(rubric) → score → keep best
iter_2: generate(base_prompt + fixes) → assess(rubric) → score → keep best
```

3 candidates × 3 iterations × 3 variants = 27 generations + 27 assessments = 54 API calls.

Monotonic improvement: if an iteration scores lower than the previous best, revert and carry forward the fix list.

### Assessment Rubric (Logo Quality Index — LQI)

| Pillar | Weight | Criteria |
|--------|--------|----------|
| Composition | 0.25 | Matrix rain top third, 2x2 charts bottom two-thirds, dissolution boundary visible |
| Color Accuracy | 0.25 | Spec hex values honored (#00FF41 rain, #00E5FF line, #FF2EC4/#7B2FFF sunburst, #FFB627 bullet, #0A0E12 bg) |
| Chart Clarity | 0.20 | 4 distinct chart types recognizable (line, bullet, sunburst, heatmap), isometric tilt |
| Neon Glow | 0.15 | Bloom/glow effects visible, cyberpunk atmosphere, underglow on chart platforms |
| Scalability | 0.10 | Legible at 128px, charts read as distinct shapes |
| Polish | 0.05 | Sharp edges, clean geometry, no artifacts or text bleed |

Convergence: LQI >= 0.80. Assessment done via Claude vision (Anthropic API, Sonnet 4.6) analyzing the generated PNG.

### Assessment Prompt

```
You are evaluating a logo for "Viz-Chat", a cyberpunk-themed data visualization app.

Score on 6 pillars (0.0 to 1.0 each):

Composition (0.25): Matrix ASCII rain in top third dissolving into 2x2 isometric chart grid in bottom two-thirds. Clear dissolution boundary.
Color Accuracy (0.25): Matrix green #00FF41, cyan line chart #00E5FF, magenta sunburst #FF2EC4, violet outer #7B2FFF, amber bullet #FFB627, dark background #0A0E12.
Chart Clarity (0.20): Four distinct chart types identifiable — line ribbon, bullet bar, sunburst rings, heatmap grid. Isometric 30-degree tilt.
Neon Glow (0.15): Bloom/glow halos around elements, neon underglow on chart platforms, cyberpunk atmosphere.
Scalability (0.10): Would charts remain distinguishable at 128px? Are shapes clean enough for small sizes?
Polish (0.05): Sharp geometric edges, no artifacts, no text rendering issues, professional finish.

Respond with ONLY this JSON:
{"Composition": <number>, "ColorAccuracy": <number>, "ChartClarity": <number>, "NeonGlow": <number>, "Scalability": <number>, "Polish": <number>, "fixes": ["<specific fix 1>", "<specific fix 2>"]}
```

## Generation Prompts

### Variant A — Logomark (1:1)

```
Professional logo for "Viz-Chat" data viz chat app. Cyberpunk neon aesthetic. Top third: vertical cascading matrix ASCII rain in glowing #00FF41 green, glyphs dissolving into geometric particles at the dissolution boundary. Bottom two-thirds: 2x2 isometric 3D arrangement of four small charts on a dark floor plane. Top-left: glowing cyan #00E5FF 3D line chart. Top-right: amber #FFB627 and green isometric bullet chart. Bottom-right: magenta #FF2EC4 to violet #7B2FFF 3D sunburst with extruded concentric rings. Bottom-left: isometric GitHub-style heatmap grid with varying square heights in green #00FF41 tones. Background #0A0E12, soft neon underglow, sharp geometric edges, high fidelity, vector style, balanced composition, centered, 1:1 square, 4K.
```

### Variant B — Lockup Vertical (4:5)

Same as Variant A prompt with appended:
```
Below the logomark, centered wordmark "Viz-Chat" in monospace font (JetBrains Mono style), weight 600, white #FFFFFF with subtle green glow, tracking +20. Gap between logo and text equals 0.6x logomark height. Aspect ratio 4:5 vertical.
```

### Variant B — Lockup Horizontal (16:9)

Same as Variant A prompt with appended:
```
To the right of the logomark, wordmark "Viz-Chat" in monospace font (JetBrains Mono style), weight 600, white #FFFFFF with subtle green glow, tracking +20. Wordmark cap-height approximately 22% of logomark height. Aspect ratio 16:9 horizontal.
```

## Script Design

**File:** `scripts/generate-logo.ts`

**Dependencies:** Node.js fetch (built-in), Anthropic SDK (already in project), sharp (for resizing/format conversion), fs/path.

**Output directory:** `assets/logo/`

```
assets/logo/
  candidates/
    A-1/iter-0.png, iter-1.png, iter-2.png, best.png, scores.json
    A-2/...
    A-3/...
    B-vert-1/...
    B-vert-2/...
    B-vert-3/...
    B-horiz-1/...
    B-horiz-2/...
    B-horiz-3/...
  final/           (user picks go here)
    logomark-1024.png
    logomark-512.png
    logomark-128.png
    favicon-32.png
    lockup-vertical.png
    lockup-horizontal.png
  generation.json   (full run log: prompts, scores, timings)
```

**Flow:**

1. Load OpenRouter key from `~/.dakka/config.json`
2. For each variant (A, B-vert, B-horiz):
   a. For each candidate (1, 2, 3):
      - iter_0: call OpenRouter with base prompt, save PNG
      - Assess via Anthropic SDK (Claude Sonnet vision), get LQI scores + fixes
      - iter_1: append fixes to prompt, regenerate, assess, keep best
      - iter_2: same, keep best of all 3 iterations
      - Save `best.png` and `scores.json`
3. Write `generation.json` with full run log
4. Print summary table and open `assets/logo/candidates/` in Finder

**Parallelism:** 3 candidates per variant can run in parallel (Promise.all). Variants run sequentially to avoid rate limits. Total wall-clock: ~5-8 minutes.

## Post-Generation

After user picks winners:
- Resize via sharp to all target sizes (1024, 512, 128, 32)
- Generate transparent + baked dark background variants
- Favicon at 32px: simplified (heatmap as texture, charts as silhouettes)
- Light-mode variant: background #F5F7FA, glow opacity reduced 60%

## Cost Estimate

- ~54 image generation calls at ~$0.04-0.08 each: $2-4
- ~27 Claude Sonnet vision assessment calls: ~$0.50
- **Total: ~$2.50-4.50**
