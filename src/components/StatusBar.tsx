import type { ControlRoomState } from '../../server/types';

interface Props {
  state: ControlRoomState;
}

function formatMs(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  return `${m}m ${s}s`;
}

export default function StatusBar({ state }: Props) {
  const { agents, wallClockMs } = state;

  const agentCount = agents.length;
  const totalIterations = agents.reduce((sum, a) => sum + a.iteration, 0);

  const convergedCount = agents.filter(
    (a) => (a.bestPqi ?? 0) >= 0.85 && a.status === 'converged'
  ).length;
  const auditPassRate =
    agentCount > 0 ? Math.round((convergedCount / agentCount) * 100) : 0;

  return (
    <div className="status-bar">
      <div className="status-item">
        <span className="status-value">{agentCount}</span>
        <span className="status-label">agents</span>
      </div>

      <div className="status-divider" />

      <div className="status-item">
        <span className="status-value">{totalIterations}</span>
        <span className="status-label">iterations</span>
      </div>

      <div className="status-divider" />

      <div className="status-item">
        <span className="status-value">{auditPassRate}%</span>
        <span className="status-label">audit pass (PQI &gt; 0.85)</span>
      </div>

      <div className="status-divider" />

      <div className="status-item">
        <span className="status-value">
          {wallClockMs != null ? formatMs(wallClockMs) : '--'}
        </span>
        <span className="status-label">wall clock</span>
      </div>

      <div className="status-divider" />

      <div className="status-item">
        <span className="status-label">stage:</span>
        <span className="status-value">{state.stage}</span>
      </div>

      {state.company && (
        <>
          <div className="status-divider" />
          <div className="status-item">
            <span className="status-label">company:</span>
            <span className="status-value">{state.company}</span>
          </div>
        </>
      )}
    </div>
  );
}
