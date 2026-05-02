import { useCallback } from 'react';
import { useCoAgent } from '@copilotkit/react-core';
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
  const { state, setState } = useCoAgent<ControlRoomState>({
    name: 'control_room',
    initialState: INITIAL_STATE,
  });

  const setCompany = useCallback(
    (slug: string) => {
      setState((prev) => ({
        ...(prev ?? INITIAL_STATE),
        company: slug,
      }));
    },
    [setState]
  );

  const getAgentFrames = useCallback(
    (agentId: string) => {
      return state?.frames?.[agentId] ?? [];
    },
    [state]
  );

  return {
    state: { ...INITIAL_STATE, ...(state ?? {}) },
    setCompany,
    getAgentFrames,
  };
}
