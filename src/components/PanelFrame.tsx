import type { AgentStatus, Frame } from '../../server/types';

interface Props {
  agent: AgentStatus | null;
  frames: Frame[];
}

/** Returns the frame with the highest PQI score (best quality). */
function getBestFrame(frames: Frame[]): Frame | null {
  if (frames.length === 0) return null;
  return frames.reduce((best, f) => (f.eval.pqi > best.eval.pqi ? f : best));
}

export default function PanelFrame({ agent, frames }: Props) {
  // Determine display state
  const isComplete =
    agent?.status === 'converged' || agent?.status === 'failed';
  const isBuilding =
    agent !== null &&
    !isComplete &&
    agent.status !== 'waiting';
  const isEmpty = agent === null || agent.status === 'waiting';

  // Choose which frame to render
  const latestFrame = frames.at(-1) ?? null;
  const bestFrame = getBestFrame(frames);
  const displayFrame = isComplete ? bestFrame : latestFrame;

  // Overlay label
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
          {displayFrame ? (
            <iframe
              className="panel-iframe"
              srcDoc={displayFrame.html}
              sandbox="allow-scripts"
              title={agent?.vizType ?? 'panel'}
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
