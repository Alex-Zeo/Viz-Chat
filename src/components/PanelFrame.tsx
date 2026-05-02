import { useMemo, useEffect } from 'react';
import { SurfaceModel, ComponentModel } from '@a2ui/web_core/v0_9';
import { A2uiSurface } from '@a2ui/react/v0_9';
import { controlRoomCatalog } from '../a2ui/echarts-catalog';
import type { AgentStatus, Frame } from '../../server/types';

interface Props {
  agent: AgentStatus | null;
  frames: Frame[];
}

function getBestFrame(frames: Frame[]): Frame | null {
  if (frames.length === 0) return null;
  return frames.reduce((best, f) => (f.eval.pqi > best.eval.pqi ? f : best));
}

const COMPONENT_ID = 'chart';

export default function PanelFrame({ agent, frames }: Props) {
  const isComplete =
    agent?.status === 'converged' || agent?.status === 'failed';
  const isBuilding =
    agent !== null &&
    !isComplete &&
    agent.status !== 'waiting';
  const isEmpty = agent === null || agent.status === 'waiting';

  const latestFrame = frames.at(-1) ?? null;
  const bestFrame = getBestFrame(frames);
  const displayFrame = isComplete ? bestFrame : latestFrame;

  const surface = useMemo(() => {
    const s = new SurfaceModel(
      `panel-${agent?.agentId ?? 'empty'}`,
      controlRoomCatalog,
    );
    if (displayFrame?.echartsOption) {
      s.componentsModel.addComponent(
        new ComponentModel(COMPONENT_ID, 'EChartsPanel', {
          option: displayFrame.echartsOption,
        }),
      );
    }
    return s;
  }, [agent?.agentId]);

  useEffect(() => {
    if (!displayFrame?.echartsOption) return;
    const existing = surface.componentsModel.get(COMPONENT_ID);
    if (existing) {
      existing.properties = { option: displayFrame.echartsOption };
    } else {
      surface.componentsModel.addComponent(
        new ComponentModel(COMPONENT_ID, 'EChartsPanel', {
          option: displayFrame.echartsOption,
        }),
      );
    }
  }, [displayFrame, surface]);

  useEffect(() => {
    return () => surface.dispose();
  }, [surface]);

  const overlayClass = isComplete
    ? agent?.status === 'failed'
      ? 'failed'
      : 'complete'
    : isBuilding
    ? 'building'
    : '';

  const panelClass = `panel-frame ${
    isEmpty ? 'panel-empty' : isBuilding ? 'panel-building' : 'panel-complete'
  }`;

  return (
    <div className={panelClass}>
      {isEmpty ? (
        <div className="panel-empty-content">
          <div className="shimmer" />
          <span className="panel-label">
            {agent ? `${agent.vizType} — waiting…` : 'Waiting…'}
          </span>
        </div>
      ) : (
        <>
          {displayFrame?.echartsOption ? (
            <A2uiSurface surface={surface} />
          ) : (
            <div className="panel-empty-content">
              <div className="shimmer" />
              <span className="panel-label">{agent?.vizType} — building…</span>
            </div>
          )}

          <div className={`panel-overlay ${overlayClass}`}>
            {isBuilding && <span className="iteration-dot" />}
            {isComplete && agent?.status === 'converged' && (
              <span className="checkmark">✓</span>
            )}
            {isComplete && agent?.status === 'failed' && (
              <span>✗</span>
            )}
            <span>
              {agent?.vizType}{' '}
              {isBuilding
                ? `iter ${agent?.iteration}/${agent?.maxIterations}`
                : agent?.status === 'converged'
                ? `PQI ${(agent?.bestPqi ?? 0).toFixed(2)}`
                : 'failed'}
            </span>
          </div>
        </>
      )}
    </div>
  );
}
