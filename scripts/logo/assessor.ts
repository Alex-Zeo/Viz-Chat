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
