import { v4 as uuid } from 'uuid';
import { createHash } from 'crypto';
import type { AgentSpec, Frame, PanelEval, EmitFn, AgentStatus } from './types.js';
import type { ToolEmitters } from './agent.js';
import {
  connectAgent,
  initAgentPage,
  renderEChartsConfig,
  captureFrame,
  updateFooter,
  disconnectAgent,
} from './agent-runner.js';
import { runDomEval } from './eval-dom.js';
import { runVisionEval } from './eval-vision.js';
import { FrameStore } from './frame-store.js';

const DEMO_MODE = process.env.DEMO_MODE === '1' || process.env.DEMO_MODE === 'true';
const MAX_ITERATIONS = DEMO_MODE ? 2 : 4;
const CONVERGENCE_PQI = 0.55;
const MIN_PILLAR = 0.35;
const REGRESSION_THRESHOLD = 0.05;
const MAX_STAGNATION = 2;
const MAX_TYPE_REJECTIONS = 3;

function buildFallbackConfig(spec: AgentSpec): object {
  const { vizType, query } = spec;
  const rows = Array.isArray(spec.dataSlice)
    ? (spec.dataSlice as Record<string, unknown>[])
    : [];
  const echartsType = vizType.echartsType;

  const labelKey = Object.keys(rows[0] ?? {}).find(k =>
    !['company_id', 'id', 'value', 'amount'].includes(k),
  ) ?? 'category';
  const valueKey = Object.keys(rows[0] ?? {}).find(k =>
    ['value', 'amount'].includes(k),
  ) ?? 'value';
  const sliced = rows.slice(0, 20);
  const labels = sliced.map(r => String(r[labelKey] ?? ''));
  const nums = sliced.map(r => Number(r[valueKey] ?? 0));

  if (['pie', 'funnel'].includes(echartsType)) {
    return {
      title: { text: `${vizType.name} — ${query.rawQuery}`, textStyle: { color: '#f1f5f9', fontSize: 13 } },
      series: [{ type: echartsType, data: labels.map((n, i) => ({ name: n, value: nums[i] })) }],
    };
  }

  if (echartsType === 'gauge') {
    return {
      title: { text: vizType.name, textStyle: { color: '#f1f5f9', fontSize: 13 } },
      series: [{ type: 'gauge', data: [{ value: nums[0] ?? 0 }] }],
    };
  }

  return {
    title: { text: `${vizType.name} — ${query.rawQuery}`, textStyle: { color: '#f1f5f9', fontSize: 13 } },
    tooltip: { trigger: 'axis' },
    xAxis: { type: 'category', data: labels },
    yAxis: { type: 'value' },
    series: [{ type: echartsType, data: nums }],
  };
}

function configHash(config: object): string {
  return createHash('md5').update(JSON.stringify(config)).digest('hex').slice(0, 12);
}

export function structuralFingerprint(config: object): string {
  const c = config as Record<string, unknown>;
  const skeleton: Record<string, unknown> = {};

  if (Array.isArray(c.series)) {
    skeleton.series = (c.series as Record<string, unknown>[]).map(s => ({
      type: s.type,
      data: s.data,
      ...(s.encode ? { encode: s.encode } : {}),
    }));
  }

  const extractData = (axis: unknown) => {
    if (!axis || typeof axis !== 'object') return undefined;
    const a = axis as Record<string, unknown>;
    return { type: a.type, data: a.data };
  };

  skeleton.xAxis = Array.isArray(c.xAxis)
    ? (c.xAxis as unknown[]).map(extractData)
    : extractData(c.xAxis);
  skeleton.yAxis = Array.isArray(c.yAxis)
    ? (c.yAxis as unknown[]).map(extractData)
    : extractData(c.yAxis);

  if (c.radar) skeleton.radar = c.radar;
  if (c.geo) skeleton.geo = c.geo;

  return createHash('md5').update(JSON.stringify(skeleton)).digest('hex').slice(0, 12);
}

export interface IterationDiagnostics {
  agentId: string;
  iteration: number;
  pqi: number;
  mechanicalScore: number;
  tier: string;
  structuralStagnation: boolean;
  fixesRepeated: boolean;
  repeatedFixCount: number;
  typeCompliant: boolean;
}

export function buildDiagnostics(
  agentId: string,
  iteration: number,
  eval_: PanelEval,
  currentFixes: string[],
  prevFixes: string[],
  structuralStagnation: boolean,
): IterationDiagnostics {
  const repeated = currentFixes.filter(f => prevFixes.includes(f));
  return {
    agentId,
    iteration,
    pqi: eval_.pqi,
    mechanicalScore: eval_.mechanicalScore,
    tier: eval_.tier,
    structuralStagnation,
    fixesRepeated: repeated.length > 0,
    repeatedFixCount: repeated.length,
    typeCompliant: eval_.typeCompliant ?? true,
  };
}

export function escalateFixes(fixes: string[], previousFixes: string[], spec: AgentSpec): string[] {
  const repeated = fixes.filter(f => previousFixes.includes(f));
  if (repeated.length === 0) return fixes;

  const rows = Array.isArray(spec.dataSlice)
    ? (spec.dataSlice as Record<string, unknown>[])
    : [];
  const sampleRow = rows[0] ?? {};
  const columns = Object.keys(sampleRow).filter(k => k !== 'company_id' && k !== 'id');

  const escalation = [
    `WARNING: These fixes were already given last iteration but NOT addressed: ${repeated.join('; ')}`,
    `Available data columns: ${columns.join(', ')}`,
    `Use a TEXT/category column (e.g., ${columns.find(k => typeof sampleRow[k] === 'string') ?? 'category'}) for xAxis.data`,
    `Use a numeric column (e.g., ${columns.find(k => typeof sampleRow[k] === 'number') ?? 'value'}) for series[].data`,
    'You MUST produce a DIFFERENT chart structure from your last output.',
  ];

  return [...fixes.filter(f => !repeated.includes(f)), ...escalation];
}

export type AgentStateUpdater = (agentId: string, update: Partial<AgentStatus>) => void;
export type FramePusher = (agentId: string, frame: Frame) => void;

export async function runRalphLoop(
  spec: AgentSpec,
  frameStore: FrameStore,
  emit: EmitFn,
  generateConfig: (spec: AgentSpec, fixes?: string[], previousConfig?: object) => Promise<{ config: object; typeCompliant: boolean }>,
  updateAgentState: AgentStateUpdater,
  pushFrame: FramePusher,
  toolEmitters?: ToolEmitters,
): Promise<Frame> {
  const { agentId, vizType, query } = spec;
  let converged = false;
  let currentConfig: object | null = null;
  let lastTypeCompliant = false;
  const seenHashes = new Set<string>();
  let stagnationCount = 0;
  let previousFixes: string[] = [];

  const conn = await connectAgent(agentId);
  let toolCallStarted = false;

  try {
    await initAgentPage(conn, `${vizType.name} — ${query.rawQuery}`);

    if (toolEmitters) {
      const dimId = spec.goals.find(g => g.startsWith('Dimension:'))?.replace('Dimension: ', '') ?? '';
      toolEmitters.emitToolStart(agentId, 'build-panel');
      toolEmitters.emitToolArgs(agentId, { vizType: spec.vizType.name, dimension: dimId });
      toolCallStarted = true;
    }

    ({ config: currentConfig, typeCompliant: lastTypeCompliant } = await generateConfig(spec));

    for (let typeRetry = 0; !lastTypeCompliant && typeRetry < MAX_TYPE_REJECTIONS; typeRetry++) {
      ({ config: currentConfig, typeCompliant: lastTypeCompliant } = await generateConfig(
        spec,
        [`CRITICAL: series[].type MUST be "${vizType.echartsType}". Your previous output used a different type. Fix this.`],
        currentConfig!,
      ));
    }

    if (!lastTypeCompliant) {
      currentConfig = buildFallbackConfig(spec);
      lastTypeCompliant = true;
    }

    for (let iteration = 1; iteration <= MAX_ITERATIONS; iteration++) {
      emit({ type: 'STEP_STARTED', stepName: `${agentId}-iter-${iteration}` });

      updateAgentState(agentId, {
        status: 'building',
        iteration,
        maxIterations: MAX_ITERATIONS,
        typeCompliant: lastTypeCompliant,
      });

      const hash = structuralFingerprint(currentConfig!);
      const wasStagnant = seenHashes.has(hash);
      if (wasStagnant) {
        stagnationCount++;
        if (stagnationCount >= MAX_STAGNATION) {
          // Before breaking, push a fallback frame so there's always a "last resort" option
          const fallbackConfig = buildFallbackConfig(spec);
          await renderEChartsConfig(conn, fallbackConfig);
          const fallbackHtml = await conn.page.content();
          const fallbackDom = runDomEval(fallbackHtml, vizType.id);
          const fallbackEval: PanelEval = {
            pqi: fallbackDom.mechanicalScore * 0.5,
            pillars: { Q: 0.3, D: 0.3, F: fallbackDom.mechanicalScore, I: 0.2, A: 0.3, P: 0.2 },
            fixes: [],
            mechanicalScore: fallbackDom.mechanicalScore,
            tier: 'dom',
            typeCompliant: true,
          };
          const fallbackFrame = await captureFrame(conn, iteration, fallbackConfig, fallbackEval);
          frameStore.push(agentId, fallbackFrame);
          pushFrame(agentId, fallbackFrame);
          emit({ type: 'STEP_FINISHED', stepName: `${agentId}-iter-${iteration}` });
          break;
        }
        // First stagnation: single clear instruction to diverge
        ({ config: currentConfig, typeCompliant: lastTypeCompliant } = await generateConfig(
          spec,
          [`Your previous output was identical (iteration ${iteration - 1}). Generate a COMPLETELY different chart structure — different axis mapping, different data grouping, different visual emphasis.`],
          undefined,
        ));
      }
      seenHashes.add(structuralFingerprint(currentConfig!));

      await renderEChartsConfig(conn, currentConfig!);

      const html = await conn.page.content();
      const domResult = runDomEval(html, vizType.id);

      let eval_: PanelEval;

      if (domResult.mechanicalScore < 0.6) {
        eval_ = {
          pqi: domResult.mechanicalScore * 0.5,
          pillars: { Q: 0.3, D: 0.3, F: domResult.mechanicalScore, I: 0.2, A: 0.3, P: 0.2 },
          fixes: domResult.fixes,
          mechanicalScore: domResult.mechanicalScore,
          tier: 'dom',
          typeCompliant: lastTypeCompliant,
        };

        const frame = await captureFrame(conn, iteration, currentConfig!, eval_);
        frameStore.push(agentId, frame);
        pushFrame(agentId, frame);

        const domDiag = buildDiagnostics(agentId, iteration, eval_, domResult.fixes, previousFixes, wasStagnant);
        emit({ type: 'CUSTOM', name: 'iteration_diagnostics', value: domDiag });
        emit({ type: 'CUSTOM', name: 'pqi_update', value: { agentId, iteration, pqi: eval_.pqi, tier: eval_.tier, fix: domResult.fixes[0] ?? '' } });

        await updateFooter(conn, iteration, MAX_ITERATIONS, eval_.pqi, eval_.pillars, 'building', domResult.fixes[0]);

        if (frameStore.hasRegression(agentId, REGRESSION_THRESHOLD)) {
          const best = frameStore.getBestFrame(agentId)!;
          currentConfig = best.echartsOption;
          await renderEChartsConfig(conn, currentConfig);
          const regressionFixes = escalateFixes([...domResult.fixes, 'Try a different approach from previous attempts'], previousFixes, spec);
          previousFixes = domResult.fixes;
          ({ config: currentConfig, typeCompliant: lastTypeCompliant } = await generateConfig(spec, regressionFixes, currentConfig));
        } else {
          updateAgentState(agentId, { status: 'fixing' });
          const escalated = escalateFixes(domResult.fixes, previousFixes, spec);
          previousFixes = domResult.fixes;
          ({ config: currentConfig, typeCompliant: lastTypeCompliant } = await generateConfig(spec, escalated, currentConfig!));
        }

        emit({ type: 'STEP_FINISHED', stepName: `${agentId}-iter-${iteration}` });
        continue;
      }

      // --- Tier 2: Vision eval path ---
      updateAgentState(agentId, { status: 'evaluating' });

      const tempEval: PanelEval = {
        pqi: 0,
        pillars: { Q: 0, D: 0, F: 0, I: 0, A: 0, P: 0 },
        fixes: [],
        mechanicalScore: domResult.mechanicalScore,
        tier: 'dom',
      };
      const capturedFrame = await captureFrame(conn, iteration, currentConfig!, tempEval);

      if (DEMO_MODE) {
        eval_ = {
          pqi: domResult.mechanicalScore * 0.7,
          pillars: { Q: 0.7, D: 0.7, F: domResult.mechanicalScore, I: 0.6, A: 0.6, P: 0.6 },
          fixes: domResult.fixes,
          mechanicalScore: domResult.mechanicalScore,
          tier: 'dom',
          typeCompliant: lastTypeCompliant,
        };
      } else {
        eval_ = await runVisionEval(capturedFrame.screenshotPath, query.rawQuery, vizType.name, domResult.mechanicalScore);
        eval_.tier = 'both';
        eval_.mechanicalScore = domResult.mechanicalScore;
        eval_.typeCompliant = lastTypeCompliant;
      }

      const frame: Frame = {
        iteration,
        timestamp: Date.now(),
        html: capturedFrame.html,
        echartsOption: currentConfig!,
        eval: eval_,
        screenshotPath: capturedFrame.screenshotPath,
      };
      frameStore.push(agentId, frame);
      pushFrame(agentId, frame);

      const visionDiag = buildDiagnostics(agentId, iteration, eval_, eval_.fixes, previousFixes, wasStagnant);
      emit({ type: 'CUSTOM', name: 'iteration_diagnostics', value: visionDiag });
      emit({ type: 'CUSTOM', name: 'pqi_update', value: { agentId, iteration, pqi: eval_.pqi, tier: eval_.tier, fix: eval_.fixes[0] ?? '' } });

      await updateFooter(conn, iteration, MAX_ITERATIONS, eval_.pqi, eval_.pillars, 'building', eval_.fixes[0]);

      const bestFrame = frameStore.getBestFrame(agentId);
      updateAgentState(agentId, {
        status: 'evaluating',
        iteration,
        currentPqi: eval_.pqi,
        bestPqi: bestFrame?.eval.pqi,
        currentFix: eval_.fixes[0],
      });

      const allPillarsAboveMin = Object.values(eval_.pillars).every((v) => v >= MIN_PILLAR);
      if (eval_.pqi >= CONVERGENCE_PQI && allPillarsAboveMin) {
        converged = true;
        await updateFooter(conn, iteration, MAX_ITERATIONS, eval_.pqi, eval_.pillars, 'converged');
        updateAgentState(agentId, { status: 'converged' });
        emit({ type: 'STEP_FINISHED', stepName: `${agentId}-iter-${iteration}` });
        break;
      }

      if (frameStore.hasRegression(agentId, REGRESSION_THRESHOLD)) {
        const best = frameStore.getBestFrame(agentId)!;
        currentConfig = best.echartsOption;
        await renderEChartsConfig(conn, currentConfig);
        const visionRegressionFixes = escalateFixes([...eval_.fixes, 'Try a different approach from previous attempts'], previousFixes, spec);
        previousFixes = eval_.fixes;
        ({ config: currentConfig, typeCompliant: lastTypeCompliant } = await generateConfig(spec, visionRegressionFixes, currentConfig));
      } else {
        const visionFixes = escalateFixes(eval_.fixes, previousFixes, spec);
        previousFixes = eval_.fixes;
        ({ config: currentConfig, typeCompliant: lastTypeCompliant } = await generateConfig(spec, visionFixes, currentConfig!));
      }

      emit({ type: 'STEP_FINISHED', stepName: `${agentId}-iter-${iteration}` });
    }

    const bestFrame = frameStore.getBestFrame(agentId);
    if (!bestFrame) throw new Error(`${agentId}: ralph loop completed with zero frames`);

    if (!converged) {
      await renderEChartsConfig(conn, bestFrame.echartsOption);
      await updateFooter(conn, bestFrame.iteration, MAX_ITERATIONS, bestFrame.eval.pqi, bestFrame.eval.pillars, 'converged');
      updateAgentState(agentId, { status: 'converged' });
    }

    if (toolEmitters) {
      const status = converged ? 'converged' : 'best-effort';
      toolEmitters.emitToolEnd(agentId);
      toolEmitters.emitToolResult(agentId, uuid(), `${spec.vizType.name} ${status} at PQI ${bestFrame.eval.pqi.toFixed(2)} after ${bestFrame.iteration} iterations`);
      toolCallStarted = false;
    }

    return bestFrame;
  } finally {
    // Ensure tool call is closed even if an error was thrown mid-loop
    if (toolCallStarted && toolEmitters) {
      toolEmitters.emitToolEnd(agentId);
      toolEmitters.emitToolResult(agentId, uuid(), `${spec.vizType.name} aborted`);
    }
    await disconnectAgent(conn);
  }
}
