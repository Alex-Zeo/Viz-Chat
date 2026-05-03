import type { RunSnapshot } from '../hooks/useControlRoom';
import CollapsibleRun from './CollapsibleRun';

interface RunHistoryProps {
  runs: RunSnapshot[];
  activeRunId: string | null;
  onSelectRun: (id: string) => void;
}

export default function RunHistory({ runs, activeRunId, onSelectRun }: RunHistoryProps) {
  if (runs.length === 0) return null;

  // Show newest first
  const sorted = [...runs].reverse();

  return (
    <div className="run-history">
      <div className="run-history__header">
        <span className="run-history__title">Run History</span>
        <span className="run-history__count">{runs.length}</span>
      </div>
      <div className="run-history__list">
        {sorted.map((run) => (
          <CollapsibleRun
            key={run.id}
            run={run}
            isActive={run.id === activeRunId}
            onSelect={() => onSelectRun(run.id)}
          />
        ))}
      </div>
    </div>
  );
}
