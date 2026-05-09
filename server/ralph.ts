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

const MAX_ITERATIONS = 4;
const CONVERGENCE_PQI = 0.72;
const MIN_PILLAR = 0.50;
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

function structuralFingerprint(config: object): string {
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

interface IterationDiagnostics {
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

function buildDiagnostics(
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

function escalateFixes(fixes: string[], previousFixes: string[], spec: AgentSpec): string[] {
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
      emitMessage(emit, `${agentId} type retry ${typeRetry + 1}/${MAX_TYPE_REJECTIONS}: wrong series type. Regenerating.`, toolEmitters, agentId);
      ({ config: currentConfig, typeCompliant: lastTypeCompliant } = await generateConfig(
        spec,
        [`CRITICAL: series[].type MUST be "${vizType.echartsType}". Your previous output used a different type. Fix this.`],
        currentConfig!,
      ));
    }

    if (!lastTypeCompliant) {
      emitMessage(emit, `${agentId}: type retries exhausted. Using deterministic fallback.`, toolEmitters, agentId);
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
      if (seenHashes.has(hash)) {
        stagnationCount++;
        emitMessage(emit, `${agentId} iter ${iteration}: stagnation detected (hash ${hash} seen before, count=${stagnationCount}). Forcing redesign.`, toolEmitters, agentId);
        if (stagnationCount >= MAX_STAGNATION) {
          emitMessage(emit, `${agentId}: max stagnation reached. Stopping early.`, toolEmitters, agentId);
          emit({ type: 'STEP_FINISHED', stepName: `${agentId}-iter-${iteration}` });
          break;
        }
        const diversityStrategies = [
          ['Restructure the data grouping: if you used categories on X-axis, put them on Y instead.', 'Use a completely different color scheme from the Okabe-Ito palette.', 'If you had multiple series, consolidate to one; if one series, split into multiple.'],
          ['Reverse the axis orientation (horizontal↔vertical).', 'Add visual emphasis: markLine, markPoint, or visualMap that was not present before.', 'Change the title to focus on a different insight from the same data.'],
          ['Aggregate the data differently: if you showed per-item, show by group; if by group, show top-N ranking.', 'Use stacked layout if not already; if stacked, use side-by-side.', 'Pick a different subset of the data to highlight.'],
        ];
        const strategy = diversityStrategies[stagnationCount % diversityStrategies.length];
        ({ config: currentConfig, typeCompliant: lastTypeCompliant } = await generateConfig(
          spec,
          [
            `STAGNATION: your output was byte-identical to iteration ${iteration - stagnationCount}. You MUST diverge.`,
            ...strategy,
          ],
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

        const domDiag = buildDiagnostics(agentId, iteration, eval_, domResult.fixes, previousFixes, seenHashes.has(structuralFingerprint(currentConfig!)));
        emit({ type: 'ITERATION_DIAGNOSTICS', ...domDiag });

        await updateFooter(conn, iteration, MAX_ITERATIONS, eval_.pqi, eval_.pillars, 'building', domResult.fixes[0]);

        if (frameStore.hasRegression(agentId, REGRESSION_THRESHOLD)) {
          const best = frameStore.getBestFrame(agentId)!;
          currentConfig = best.echartsOption;
          await renderEChartsConfig(conn, currentConfig);
          emitMessage(emit, `${agentId} regression detected (DOM tier, PQI ${eval_.pqi.toFixed(2)} vs best ${best.eval.pqi.toFixed(2)}). Reverting to iteration ${best.iteration}.`, toolEmitters, agentId);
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

      eval_ = await runVisionEval(capturedFrame.screenshotPath, query.rawQuery, vizType.name, domResult.mechanicalScore);
      eval_.tier = 'both';
      eval_.mechanicalScore = domResult.mechanicalScore;
      eval_.typeCompliant = lastTypeCompliant;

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

      const visionDiag = buildDiagnostics(agentId, iteration, eval_, eval_.fixes, previousFixes, false);
      emit({ type: 'ITERATION_DIAGNOSTICS', ...visionDiag });

      await updateFooter(conn, iteration, MAX_ITERATIONS, eval_.pqi, eval_.pillars, 'building', eval_.fixes[0]);

      const bestFrame = frameStore.getBestFrame(agentId);
      updateAgentState(agentId, {
        status: 'evaluating',
        iteration,
        currentPqi: eval_.pqi,
        bestPqi: bestFrame?.eval.pqi,
        currentFix: eval_.fixes[0],
      });

      emitMessage(
        emit,
        `${agentId} iter ${iteration}: PQI=${eval_.pqi.toFixed(2)} [Q=${eval_.pillars.Q.toFixed(1)} D=${eval_.pillars.D.toFixed(1)} F=${eval_.pillars.F.toFixed(1)} I=${eval_.pillars.I.toFixed(1)} A=${eval_.pillars.A.toFixed(1)} P=${eval_.pillars.P.toFixed(1)}]${lastTypeCompliant ? '' : ' ⚠ TYPE MISMATCH'}`,
        toolEmitters,
        agentId,
      );

      const allPillarsAboveMin = Object.values(eval_.pillars).every((v) => v >= MIN_PILLAR);
      if (eval_.pqi >= CONVERGENCE_PQI && allPillarsAboveMin) {
        converged = true;
        await updateFooter(conn, iteration, MAX_ITERATIONS, eval_.pqi, eval_.pillars, 'converged');
        updateAgentState(agentId, { status: 'converged' });
        emitMessage(emit, `${agentId} CONVERGED at iteration ${iteration} with PQI ${eval_.pqi.toFixed(2)}`, toolEmitters, agentId);
        emit({ type: 'STEP_FINISHED', stepName: `${agentId}-iter-${iteration}` });
        break;
      }

      if (frameStore.hasRegression(agentId, REGRESSION_THRESHOLD)) {
        const best = frameStore.getBestFrame(agentId)!;
        currentConfig = best.echartsOption;
        await renderEChartsConfig(conn, currentConfig);
        emitMessage(emit, `${agentId} regression detected (${eval_.pqi.toFixed(2)} vs best ${best.eval.pqi.toFixed(2)}). Reverting to iteration ${best.iteration}.`, toolEmitters, agentId);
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
      emitMessage(emit, `${agentId} did not converge. Using best frame (iteration ${bestFrame.iteration}, PQI ${bestFrame.eval.pqi.toFixed(2)}).`, toolEmitters, agentId);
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

function emitMessage(emit: EmitFn, text: string, _toolEmitters?: ToolEmitters, _agentId?: string): void {
  const messageId = uuid();
  emit({ type: 'TEXT_MESSAGE_START', messageId, role: 'assistant' });
  emit({ type: 'TEXT_MESSAGE_CONTENT', messageId, delta: text });
  emit({ type: 'TEXT_MESSAGE_END', messageId });
}
