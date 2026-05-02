import Anthropic from '@anthropic-ai/sdk';
import { readFileSync } from 'fs';
import type { PanelEval } from './types.js';

const client = new Anthropic();

export async function runVisionEval(
  screenshotPath: string,
  query: string,
  vizTypeName: string,
  mechanicalScore: number
): Promise<PanelEval> {
  // 1. Read screenshot file as base64
  const imageData = readFileSync(screenshotPath);
  const base64Image = imageData.toString('base64');

  // 2. Build adversarial evaluation prompt
  const prompt = buildEvalPrompt(query, vizTypeName);

  // 3. Call Claude Sonnet with vision
  const response = await client.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 1024,
    messages: [{
      role: 'user',
      content: [
        {
          type: 'image',
          source: {
            type: 'base64',
            media_type: 'image/png',
            data: base64Image,
          },
        },
        {
          type: 'text',
          text: prompt,
        },
      ],
    }],
  });

  // 4. Parse response — extract JSON from Claude's response
  const parsed = parseEvalResponse(response);

  // 5. Calculate PQI
  const pqi = 0.25 * parsed.Q + 0.20 * parsed.D + 0.20 * parsed.F
            + 0.15 * parsed.I + 0.10 * parsed.A + 0.10 * parsed.P;

  return {
    pqi,
    pillars: { Q: parsed.Q, D: parsed.D, F: parsed.F, I: parsed.I, A: parsed.A, P: parsed.P },
    fixes: parsed.fixes,
    mechanicalScore,
    tier: 'vision',
  };
}

function buildEvalPrompt(query: string, vizTypeName: string): string {
  return `You are a ruthless data visualization critic evaluating a ${vizTypeName} chart.

The user asked: "${query}"

Score this visualization on 6 pillars (0.0 to 1.0 each):

Q — Question Relevance (weight 0.25): Does this viz help answer the user's query? Is the right data shown? Does the title describe the insight, not the chart type? Does the subtitle provide a key takeaway number? Would someone understand the answer by looking at it?

D — Data Density (weight 0.20): Data-ink ratio. No chart junk. Information per pixel. Is screen space used efficiently? Are labels and legends earning their space? Is data sorted for readability (descending for bars)?

F — Fidelity (weight 0.20): Axes labeled with units? Title present and descriptive? Legend clear? Numbers formatted with K/M suffixes? Grid margins prevent clipping? axisTick.alignWithLabel for categories?

I — Interactivity (weight 0.15): Tooltip with formatter? emphasis.focus configured? Visual feedback on hover (shadow, highlight)? Legend toggleable?

A — Accessibility (weight 0.10): Okabe-Ito colorblind-safe palette? Inter font family? Font size >= 12px? Sufficient contrast against #0f172a? Muted labels use #94a3b8?

P — Polish (weight 0.10): Grid margins (left:60, top:70)? No clipping? Series styling polished (borderRadius on bars, symbolSize on scatter, lineStyle.width:2)? visualMap or gradient encoding? Subtitle with contextual insight?

Publication-ready scores 0.9+. Most charts score 0.4-0.6. Do not be generous.

Respond with ONLY this JSON (no markdown, no explanation):
{
  "Q": <number>,
  "D": <number>,
  "F": <number>,
  "I": <number>,
  "A": <number>,
  "P": <number>,
  "fixes": ["<specific fix 1>", "<specific fix 2>", ...]
}`;
}

interface ParsedPillars {
  Q: number;
  D: number;
  F: number;
  I: number;
  A: number;
  P: number;
  fixes: string[];
}

function parseEvalResponse(response: Anthropic.Message): ParsedPillars {
  // Extract text content from the response
  const textBlock = response.content.find(
    (block): block is Anthropic.TextBlock => block.type === 'text'
  );

  if (!textBlock) {
    return defaultPillars('No text block in response');
  }

  const rawText = textBlock.text.trim();

  // Strip potential markdown code fences (```json ... ```)
  const jsonText = rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(jsonText) as Record<string, unknown>;
  } catch {
    return defaultPillars(`JSON parse failed: ${rawText.slice(0, 120)}`);
  }

  // Clamp a value to [0, 1], defaulting to 0.3 if not a valid number
  const clamp = (key: string): number => {
    const v = parsed[key];
    if (typeof v !== 'number' || !Number.isFinite(v)) return 0.3;
    return Math.min(1, Math.max(0, v));
  };

  const fixes: string[] = Array.isArray(parsed['fixes'])
    ? (parsed['fixes'] as unknown[])
        .filter((f): f is string => typeof f === 'string')
    : [];

  return {
    Q: clamp('Q'),
    D: clamp('D'),
    F: clamp('F'),
    I: clamp('I'),
    A: clamp('A'),
    P: clamp('P'),
    fixes,
  };
}

function defaultPillars(reason: string): ParsedPillars {
  return {
    Q: 0.3,
    D: 0.3,
    F: 0.3,
    I: 0.3,
    A: 0.3,
    P: 0.3,
    fixes: [`Vision eval parse error: ${reason}`],
  };
}
