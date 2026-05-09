import { CopilotKit } from '@copilotkit/react-core';
import { CopilotSidebar } from '@copilotkit/react-ui';
import '@copilotkit/react-ui/styles.css';
import CompositorGrid from './components/CompositorGrid';
import StatusBar from './components/StatusBar';
import CompanySelector from './components/CompanySelector';
import RunHistory from './components/RunHistory';
import { useControlRoom } from './hooks/useControlRoom';
import { controlRoomCatalog } from './a2ui/echarts-catalog';

function ControlRoomApp() {
  const { state, liveState, setCompany, runs, activeRunId, selectRun } = useControlRoom();

  return (
    <div className="app-layout">
      <div className="compositor-area">
        <div className="compositor-header">
          <CompanySelector
            value={state.company}
            onChange={setCompany}
          />
          {state.query && (
            <div className="query-display">
              {state.query}
            </div>
          )}
          <div className="stage-badge" data-stage={state.stage}>
            {state.stage}
          </div>
        </div>
        <CompositorGrid state={state} />
      </div>

      <div className="sidebar-area">
        <RunHistory runs={runs} activeRunId={activeRunId} onSelectRun={selectRun} />
        <div className="copilot-wrap">
        <CopilotSidebar
          defaultOpen={true}
          clickOutsideToClose={false}
          hitEscapeToClose={false}
          labels={{
            title: 'Control Room',
            initial: 'Ask me to analyze a company. Example: "Show me revenue trends and churn for meridian-capital"',
          }}
          instructions={`You are the Control Room orchestrator. When the user asks about a company's data,
start the control_room agent to generate visualizations. The agent will probe the data,
rank visualization types, spin up panel agents, and build an interactive dashboard.
Current company: ${state.company || 'none selected'}.
Current stage: ${state.stage}.`}
        />
        </div>
      </div>

      <div className="status-bar-area">
        <StatusBar state={state} />
      </div>
    </div>
  );
}

export default function App() {
  return (
    <CopilotKit runtimeUrl="/copilotkit" a2ui={{ catalog: controlRoomCatalog }}>
      <ControlRoomApp />
    </CopilotKit>
  );
}
