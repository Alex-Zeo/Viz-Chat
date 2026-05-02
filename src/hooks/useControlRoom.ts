import { useCallback, useEffect, useRef, useState } from 'react';
import type { ControlRoomState } from '../../server/types';

export interface RunHistoryEntry {
  id: string;
  query: string;
  company: string;
  timestamp: number;
  synthesis?: string;
  wallClockMs?: number;
  agentCount: number;
}

const INITIAL_STATE: ControlRoomState = {
  query: '',
  company: '',
  stage: 'idle',
  agents: [],
  frames: {},
  synthesis: undefined,
  wallClockMs: undefined,
};

export function useControlRoom() {
  const [state, setState] = useState<ControlRoomState>(INITIAL_STATE);
  const [history, setHistory] = useState<RunHistoryEntry[]>([]);
  const lastRunRef = useRef<string>('');

  useEffect(() => {
    const es = new EventSource('/api/state-stream');
    es.onmessage = (evt) => {
      try {
        const newState: ControlRoomState = JSON.parse(evt.data);
        setState(newState);

        // Track completed runs in history
        if (newState.stage === 'done' && newState.query && newState.query !== lastRunRef.current) {
          lastRunRef.current = newState.query;
          setHistory(prev => {
            const entry: RunHistoryEntry = {
              id: `${Date.now()}`,
              query: newState.query,
              company: newState.company,
              timestamp: Date.now(),
              synthesis: newState.synthesis,
              wallClockMs: newState.wallClockMs,
              agentCount: newState.agents.length,
            };
            return [entry, ...prev].slice(0, 20);
          });
        }
      } catch {}
    };
    return () => es.close();
  }, []);

  const setCompany = useCallback((slug: string) => {
    setState((prev) => ({ ...prev, company: slug }));
  }, []);

  return { state, setCompany, history };
}
