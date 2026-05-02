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

/**
 * Self-correcting render loop for a single agent panel.
 *
 * 1. Connect to Chrome via CDP
 * 2. Initialize page with ECharts + design tokens
 * 3. Render initial chart config
 * 4. Evaluate (Tier 1 DOM, then Tier 2 Vision if DOM passes)
 * 5. If not converged, apply fixes and re-render
 * 6. Repeat up to MAX_ITERATIONS
 * 7. Pick best frame if convergence fails
 */
export async function runRalphLoop(
  spec: AgentSpec,
  frameStore: FrameStore,
  emit: EmitFn,
  generateConfig: (spec: AgentSpec, fixes?: string[], previousConfig?: object) => Promise<object>,
): Promise<Frame> {
  function emitFrameToFrontend(agentId: string, frame: Frame): void {
    const frames = frameStore.getFrames(agentId);
    emit({
      type: 'STATE_DELTA',
      delta: [{
        op: 'replace' as const,
        path: `/frames/${agentId}`,
        value: [...frames],
      }],
    });
  }
  const { agentId, vizType, query } = spec;
  let converged = false;
  let currentConfig: object | null = null;

  // Connect to Chrome
  const conn = await connectAgent(agentId);

  try {
    // Initialize page with ECharts + design tokens
    await initAgentPage(conn, `${vizType.name} — ${query.rawQuery}`);

    // Generate initial ECharts config using Claude
    currentConfig = await generateConfig(spec);

    for (let iteration = 1; iteration <= MAX_ITERATIONS; iteration++) {
      // Emit step started
      emit({
        type: 'STEP_STARTED',
        stepName: `${agentId}-iter-${iteration}`,
      });

      // Update agent status — use 'add' to be robust against init order
      const agentIdx = getAgentIndex(agentId);
      const statusPayload: AgentStatus = {
        agentId,
        vizType: vizType.name,
        status: 'building',
        iteration,
        maxIterations: MAX_ITERATIONS,
      };
      emit({
        type: 'STATE_DELTA',
        delta: [
          {
            op: iteration === 1 ? 'add' : 'replace',
            path: `/agents/${agentIdx}`,
            value: statusPayload,
          },
        ],
      });

      // 1. Render ECharts config
      await renderEChartsConfig(conn, currentConfig!);

      // 2. Tier 1 DOM eval
      const html = await conn.page.content();
      const domResult = runDomEval(html, vizType.id);

      let eval_: PanelEval;

      if (domResult.mechanicalScore < 0.6) {
        // DOM eval failed — skip vision, use DOM-only eval
        eval_ = {
          pqi: domResult.mechanicalScore * 0.5,
          pillars: { Q: 0.3, D: 0.3, F: domResult.mechanicalScore, I: 0.2, A: 0.3, P: 0.2 },
          fixes: domResult.fixes,
          mechanicalScore: domResult.mechanicalScore,
          tier: 'dom',
        };

        // Capture frame BEFORE generating next config — the frame must record
        // the config that was actually rendered/screenshotted/evaluated.
        const frame = await captureFrame(conn, iteration, currentConfig!, eval_);
        frameStore.push(agentId, frame);
        emitFrameToFrontend(agentId, frame);

        await updateFooter(
          conn,
          iteration,
          MAX_ITERATIONS,
          eval_.pqi,
          eval_.pillars,
          'building',
          domResult.fixes[0],
        );

        // Check regression even on DOM-fail path
        if (frameStore.hasRegression(agentId, REGRESSION_THRESHOLD)) {
          const best = frameStore.getBestFrame(agentId)!;
          currentConfig = best.echartsOption;
          await renderEChartsConfig(conn, currentConfig);

          emitMessage(emit, `${agentId} regression detected (DOM tier, PQI ${eval_.pqi.toFixed(2)} vs best ${best.eval.pqi.toFixed(2)}). Reverting to iteration ${best.iteration}.`);

          currentConfig = await generateConfig(
            spec,
            [...domResult.fixes, 'Try a different approach from previous attempts'],
            currentConfig,
          );
        } else {
          // Update status to fixing
          emit({
            type: 'STATE_DELTA',
            delta: [
              {
                op: 'replace',
                path: `/agents/${agentIdx}/status`,
                value: 'fixing',
              },
            ],
          });

          // Apply DOM fixes for next iteration
          currentConfig = await generateConfig(spec, domResult.fixes, currentConfig!);
        }

        emit({ type: 'STEP_FINISHED', stepName: `${agentId}-iter-${iteration}` });
        continue;
      }

      // --- Tier 2: Vision eval path (mechanicalScore >= 0.6) ---

      // 3. Update status to evaluating
      emit({
        type: 'STATE_DELTA',
        delta: [
          {
            op: 'replace',
            path: `/agents/${agentIdx}/status`,
            value: 'evaluating',
          },
        ],
      });

      // 4. Capture frame for vision eval (screenshot + html snapshot)
      const tempEval: PanelEval = {
        pqi: 0,
        pillars: { Q: 0, D: 0, F: 0, I: 0, A: 0, P: 0 },
        fixes: [],
        mechanicalScore: domResult.mechanicalScore,
        tier: 'dom',
      };
      const capturedFrame = await captureFrame(conn, iteration, currentConfig!, tempEval);

      // 5. Tier 2 Vision eval (~2s)
      eval_ = await runVisionEval(
        capturedFrame.screenshotPath,
        query.rawQuery,
        vizType.name,
        domResult.mechanicalScore,
      );
      eval_.tier = 'both';
      eval_.mechanicalScore = domResult.mechanicalScore;

      // Update the frame with the real eval (reuse screenshot path from capture)
      const frame: Frame = {
        iteration,
        timestamp: Date.now(),
        html: capturedFrame.html,
        echartsOption: currentConfig!,
        eval: eval_,
        screenshotPath: capturedFrame.screenshotPath,
      };
      frameStore.push(agentId, frame);
      emitFrameToFrontend(agentId, frame);

      // Update footer
      await updateFooter(
        conn,
        iteration,
        MAX_ITERATIONS,
        eval_.pqi,
        eval_.pillars,
        'building',
        eval_.fixes[0],
      );

      // Update agent status with PQI
      const bestFrame = frameStore.getBestFrame(agentId);
      emit({
        type: 'STATE_DELTA',
        delta: [
          {
            op: 'replace',
            path: `/agents/${agentIdx}`,
            value: {
              agentId,
              vizType: vizType.name,
              status: 'evaluating',
              iteration,
              maxIterations: MAX_ITERATIONS,
              currentPqi: eval_.pqi,
              bestPqi: bestFrame?.eval.pqi,
              currentFix: eval_.fixes[0],
            } satisfies AgentStatus,
          },
        ],
      });

      // Stream eval results to chat
      emitMessage(
        emit,
        `${agentId} iter ${iteration}: PQI=${eval_.pqi.toFixed(2)} [Q=${eval_.pillars.Q.toFixed(1)} D=${eval_.pillars.D.toFixed(1)} F=${eval_.pillars.F.toFixed(1)} I=${eval_.pillars.I.toFixed(1)} A=${eval_.pillars.A.toFixed(1)} P=${eval_.pillars.P.toFixed(1)}]`,
      );

      // 6. Check convergence
      const allPillarsAboveMin = Object.values(eval_.pillars).every((v) => v >= MIN_PILLAR);
      if (eval_.pqi >= CONVERGENCE_PQI && allPillarsAboveMin) {
        converged = true;
        await updateFooter(conn, iteration, MAX_ITERATIONS, eval_.pqi, eval_.pillars, 'converged');

        emit({
          type: 'STATE_DELTA',
          delta: [
            {
              op: 'replace',
              path: `/agents/${agentIdx}/status`,
              value: 'converged',
            },
          ],
        });

        emitMessage(emit, `${agentId} CONVERGED at iteration ${iteration} with PQI ${eval_.pqi.toFixed(2)}`);
        emit({ type: 'STEP_FINISHED', stepName: `${agentId}-iter-${iteration}` });
        break;
      }

      // 7. Check for regression
      if (frameStore.hasRegression(agentId, REGRESSION_THRESHOLD)) {
        // Revert to best config
        const best = frameStore.getBestFrame(agentId)!;
        currentConfig = best.echartsOption;
        await renderEChartsConfig(conn, currentConfig);

        emitMessage(
          emit,
          `${agentId} regression detected (${eval_.pqi.toFixed(2)} vs best ${best.eval.pqi.toFixed(2)}). Reverting to iteration ${best.iteration}.`,
        );

        // Generate new config with different fix strategy
        currentConfig = await generateConfig(
          spec,
          [...eval_.fixes, 'Try a different approach from previous attempts'],
          currentConfig,
        );
      } else {
        // Apply fixes for next iteration
        currentConfig = await generateConfig(spec, eval_.fixes, currentConfig!);
      }

      emit({ type: 'STEP_FINISHED', stepName: `${agentId}-iter-${iteration}` });
    }

    // After loop: pick best frame if not converged
    const bestFrame = frameStore.getBestFrame(agentId);

    if (!bestFrame) {
      // Edge case: no frames were ever pushed (e.g. first renderEChartsConfig threw).
      // Return a minimal failure frame.
      throw new Error(`${agentId}: ralph loop completed with zero frames`);
    }

    if (!converged) {
      // Render best frame
      await renderEChartsConfig(conn, bestFrame.echartsOption);
      await updateFooter(
        conn,
        bestFrame.iteration,
        MAX_ITERATIONS,
        bestFrame.eval.pqi,
        bestFrame.eval.pillars,
        'converged',
      );

      emitMessage(
        emit,
        `${agentId} did not converge. Using best frame (iteration ${bestFrame.iteration}, PQI ${bestFrame.eval.pqi.toFixed(2)}).`,
      );

      emit({
        type: 'STATE_DELTA',
        delta: [
          {
            op: 'replace',
            path: `/agents/${getAgentIndex(agentId)}/status`,
            value: 'converged',
          },
        ],
      });
    }

    return bestFrame;
  } finally {
    await disconnectAgent(conn);
  }
}

/** Extract numeric index from "agent-0", "agent-1", etc. */
function getAgentIndex(agentId: string): number {
  const match = agentId.match(/agent-(\d+)/);
  return match ? parseInt(match[1], 10) : 0;
}

/** Emit a 3-part AG-UI text message (START / CONTENT / END). */
function emitMessage(emit: EmitFn, text: string): void {
  const messageId = uuid();
  emit({ type: 'TEXT_MESSAGE_START', messageId, role: 'assistant' });
  emit({ type: 'TEXT_MESSAGE_CONTENT', messageId, delta: text });
  emit({ type: 'TEXT_MESSAGE_END', messageId });
}
