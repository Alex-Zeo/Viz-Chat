import { useCallback, useEffect, useState } from 'react';
import type { ControlRoomState } from '../../server/types';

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

  useEffect(() => {
    const es = new EventSource('/api/state-stream');
    es.onmessage = (evt) => {
      try {
        setState(JSON.parse(evt.data));
      } catch {}
    };
    return () => es.close();
  }, []);

  const setCompany = useCallback((slug: string) => {
    setState((prev) => ({ ...prev, company: slug }));
  }, []);

  return { state, setCompany };
}
