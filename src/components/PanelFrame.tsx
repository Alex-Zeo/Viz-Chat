import ReactECharts from 'echarts-for-react';
import type { AgentStatus, WireFrame } from '../../server/types';

interface Props {
  agent: AgentStatus | null;
  frames: WireFrame[];
}

function getBestFrame(frames: WireFrame[]): WireFrame | null {
  if (frames.length === 0) return null;
  return frames.reduce((best, f) => (f.eval.pqi > best.eval.pqi ? f : best));
}

function stripFunctionStrings(obj: any): any {
  if (typeof obj === 'string' && /^\s*function\s*\(/.test(obj)) return undefined;
  if (Array.isArray(obj)) return obj.map(stripFunctionStrings);
  if (obj && typeof obj === 'object') {
    const out: any = {};
    for (const [k, v] of Object.entries(obj)) {
      const cleaned = stripFunctionStrings(v);
      if (cleaned !== undefined) out[k] = cleaned;
    }
    return out;
  }
  return obj;
}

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
            <ReactECharts
              option={{
                backgroundColor: 'transparent',
                ...stripFunctionStrings(displayFrame.echartsOption),
              }}
              style={{ height: '100%', width: '100%' }}
              opts={{ renderer: 'canvas' }}
              theme="dark"
            />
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
