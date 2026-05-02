import { v4 as uuid } from 'uuid';
import type { AgentSpec, Frame, PanelEval, EmitFn, AgentStatus } from './types.js';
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

const MAX_ITERATIONS = 10;
const CONVERGENCE_PQI = 0.72;
const MIN_PILLAR = 0.50;
const REGRESSION_THRESHOLD = 0.05;

export type AgentStateUpdater = (agentId: string, update: Partial<AgentStatus>) => void;
export type FramePusher = (agentId: string, frame: Frame) => void;

export async function runRalphLoop(
  spec: AgentSpec,
  frameStore: FrameStore,
  emit: EmitFn,
  generateConfig: (spec: AgentSpec, fixes?: string[], previousConfig?: object) => Promise<object>,
  updateAgentState: AgentStateUpdater,
  pushFrame: FramePusher,
): Promise<Frame> {
  const { agentId, vizType, query } = spec;
  let converged = false;
  let currentConfig: object | null = null;

  const conn = await connectAgent(agentId);

  try {
    await initAgentPage(conn, `${vizType.name} — ${query.rawQuery}`);
    currentConfig = await generateConfig(spec);

    for (let iteration = 1; iteration <= MAX_ITERATIONS; iteration++) {
      emit({ type: 'STEP_STARTED', stepName: `${agentId}-iter-${iteration}` });

      updateAgentState(agentId, {
        status: 'building',
        iteration,
        maxIterations: MAX_ITERATIONS,
      });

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
        };

        const frame = await captureFrame(conn, iteration, currentConfig!, eval_);
        frameStore.push(agentId, frame);
        pushFrame(agentId, frame);

        await updateFooter(conn, iteration, MAX_ITERATIONS, eval_.pqi, eval_.pillars, 'building', domResult.fixes[0]);

        if (frameStore.hasRegression(agentId, REGRESSION_THRESHOLD)) {
          const best = frameStore.getBestFrame(agentId)!;
          currentConfig = best.echartsOption;
          await renderEChartsConfig(conn, currentConfig);
          emitMessage(emit, `${agentId} regression detected (DOM tier, PQI ${eval_.pqi.toFixed(2)} vs best ${best.eval.pqi.toFixed(2)}). Reverting to iteration ${best.iteration}.`);
          currentConfig = await generateConfig(spec, [...domResult.fixes, 'Try a different approach from previous attempts'], currentConfig);
        } else {
          updateAgentState(agentId, { status: 'fixing' });
          currentConfig = await generateConfig(spec, domResult.fixes, currentConfig!);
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
        `${agentId} iter ${iteration}: PQI=${eval_.pqi.toFixed(2)} [Q=${eval_.pillars.Q.toFixed(1)} D=${eval_.pillars.D.toFixed(1)} F=${eval_.pillars.F.toFixed(1)} I=${eval_.pillars.I.toFixed(1)} A=${eval_.pillars.A.toFixed(1)} P=${eval_.pillars.P.toFixed(1)}]`,
      );

      const allPillarsAboveMin = Object.values(eval_.pillars).every((v) => v >= MIN_PILLAR);
      if (eval_.pqi >= CONVERGENCE_PQI && allPillarsAboveMin) {
        converged = true;
        await updateFooter(conn, iteration, MAX_ITERATIONS, eval_.pqi, eval_.pillars, 'converged');
        updateAgentState(agentId, { status: 'converged' });
        emitMessage(emit, `${agentId} CONVERGED at iteration ${iteration} with PQI ${eval_.pqi.toFixed(2)}`);
        emit({ type: 'STEP_FINISHED', stepName: `${agentId}-iter-${iteration}` });
        break;
      }

      if (frameStore.hasRegression(agentId, REGRESSION_THRESHOLD)) {
        const best = frameStore.getBestFrame(agentId)!;
        currentConfig = best.echartsOption;
        await renderEChartsConfig(conn, currentConfig);
        emitMessage(emit, `${agentId} regression detected (${eval_.pqi.toFixed(2)} vs best ${best.eval.pqi.toFixed(2)}). Reverting to iteration ${best.iteration}.`);
        currentConfig = await generateConfig(spec, [...eval_.fixes, 'Try a different approach from previous attempts'], currentConfig);
      } else {
        currentConfig = await generateConfig(spec, eval_.fixes, currentConfig!);
      }

      emit({ type: 'STEP_FINISHED', stepName: `${agentId}-iter-${iteration}` });
    }

    const bestFrame = frameStore.getBestFrame(agentId);
    if (!bestFrame) throw new Error(`${agentId}: ralph loop completed with zero frames`);

    if (!converged) {
      await renderEChartsConfig(conn, bestFrame.echartsOption);
      await updateFooter(conn, bestFrame.iteration, MAX_ITERATIONS, bestFrame.eval.pqi, bestFrame.eval.pillars, 'converged');
      emitMessage(emit, `${agentId} did not converge. Using best frame (iteration ${bestFrame.iteration}, PQI ${bestFrame.eval.pqi.toFixed(2)}).`);
      updateAgentState(agentId, { status: 'converged' });
    }

    return bestFrame;
  } finally {
    await disconnectAgent(conn);
  }
}

function emitMessage(emit: EmitFn, text: string): void {
  const messageId = uuid();
  emit({ type: 'TEXT_MESSAGE_START', messageId, role: 'assistant' });
  emit({ type: 'TEXT_MESSAGE_CONTENT', messageId, delta: text });
  emit({ type: 'TEXT_MESSAGE_END', messageId });
}
