# Stage 6.5: VERIFY — Dashboard Integration & Interaction Testing Ralph Loop

## Position in Pipeline

```
Parse → Probe → Rank → Assign → Build → Compose → VERIFY → Answer
                                                      ↑ new
```

The VERIFY stage runs AFTER all 4 panels are composed into the dashboard and BEFORE the synthesis answer is generated. It treats the rendered dashboard as an artifact under audit — the same way the Build stage treats each individual ECharts config.

## Core Principle

> The ralph loop in Build fixes individual panel configs. The ralph loop in VERIFY fixes the assembled dashboard. One operates on ECharts JSON; the other operates on live DOM + console + network state.

## Viewport Containment Invariant

**Every rendered element MUST be visually contained within the viewport.** This is not a guideline — it is a hard invariant enforced by T8 and the DQI Completeness dimension.

### Rules

1. **No fixed pixel heights on containers.** Use `flex: 1 1 0%` with `min-height: 0` for growable regions. Use `flex: 0 0 auto` for fixed-size elements (headers, input bars).
2. **`overflow: hidden` on every layout wrapper** as a safety net. The one exception is the messages scroll area, which uses `overflow-y: auto`.
3. **All sizing is relative** (flex ratios, percentages). The only absolute values allowed are padding, gap, border, and font-size.
4. **Third-party widget embedding** (CopilotKit, etc.) requires overriding `position: fixed` → `position: static` and `width/height: 100%` through the entire internal DOM chain. Missing any link in the chain collapses layout to zero.
5. **DOM presence ≠ visual accessibility.** An element can exist in the DOM, pass every attribute check, and still be invisible (zero-width ancestor, overflow clipping, fixed positioning pushing it off-screen). All verification MUST include visual bounds checks (T8).
6. **Portal-based overlays** (toasts, notifications, modals) from third-party libraries must be suppressed via CSS when they escape the intended layout container. They are not in the component's DOM subtree and cannot be caught by subtree-scoped checks.

### Enforcement

- **T8 (Visual Bounds Verification)** checks every interactive element on every verify cycle
- **T5 (Sidebar Chat Functional)** includes dedicated visual bounds checks for the chat input
- **DQI Completeness dimension** scores 0.0 if any panel is blank — which includes being pushed off-screen
- Severity: **CRITICAL** for interactive elements (chat input, selectors), **HIGH** for display elements (panels, status bar)

This is not a single pass. It is an iterative convergence loop modeled on the dashboard-qa-loop vault skill and the karpathy ratchet pattern. The loop runs until:
- Zero CRITICAL/HIGH issues remain, AND
- Dashboard DQI >= 0.90

## Self-* Pattern Integration

| Pattern | Where it applies | Vault source |
|---------|-----------------|--------------|
| **Self-evaluating** | PQI per panel (Build stage) + DQI per dashboard (Verify stage). Two-tier: structural (code-based DOM checks) + semantic (console + interaction) | `definitions/data-quality-index` |
| **Self-improving** | Karpathy ratchet wraps DQI — each verify cycle must beat or match the previous. Gains locked in spec.json ratchetLog. Regressions revert to last-good state | `skills/karpathy-ratchet` (Pattern 3) |
| **Self-healing** | Console errors → classify root cause → apply fix → re-render. Layout overflow → adjust config → re-capture. Missing panel → re-trigger ralph loop for that agent | `skills/dashboard-qa-loop` Phase 2 |
| **Self-documenting** | Every issue discovered gets a structured catalog entry. Every fix gets a before/after diff. The final DQI breakdown is emitted to the chat sidebar as an audit trail | `skills/self-improving-agent-patterns` (Pattern 4: Compiler Wiki) |

## DQI: Dashboard Quality Index

DQI is a composite score over 7 dimensions, adapted from the vault's data-quality-index definition for rendered UI:

| Dimension | Weight | Score 1.0 | Score 0.0 |
|-----------|--------|-----------|-----------|
| **Completeness** | 0.20 | All 4 panels rendered with chart canvas | Any panel blank or errored |
| **Accuracy** | 0.20 | Chart data series match source data slice row counts/labels | Data mismatch or NaN values |
| **Fidelity** | 0.15 | All panels PQI >= 0.85, titles describe insights | Any panel below PQI threshold |
| **Consistency** | 0.15 | All panels use Okabe-Ito palette, Inter font, design token colors | Mixed fonts/palettes/colors |
| **Interactivity** | 0.10 | Tooltip triggers on hover, no viewport overflow | Tooltips missing or clipped |
| **Console Health** | 0.10 | 0 JS errors, 0 unhandled rejections | Any console error present |
| **Performance** | 0.10 | All panels render in < 2s, no layout shift | Slow render or visible jank |

```
DQI = 0.20*Completeness + 0.20*Accuracy + 0.15*Fidelity + 0.15*Consistency
    + 0.10*Interactivity + 0.10*ConsoleHealth + 0.10*Performance
```

Production-ready: DQI >= 0.95. Hackathon-ready: DQI >= 0.90. Needs remediation: DQI < 0.85.

## The Loop

```
VERIFY ralph loop:

  MAX_VERIFY_CYCLES = 5

  for cycle in 1..MAX_VERIFY_CYCLES:

    ── Phase 0: Element Discovery ──────────────────────────
    Navigate to dashboard URL
    Enumerate all interactive elements (panels, controls, sidebar)
    Capture full-page screenshot
    Record console messages (errors + warnings)

    ── Phase 1: Issue Catalog ──────────────────────────────
    Run 4-lens inspection on each element:

      DS Lens (Data Accuracy):
        For each panel, extract rendered data points from DOM
        Compare against source dataSlice row counts and labels
        Flag mismatches as CRITICAL

      DE Lens (API Contract):
        Verify /api/companies returns expected shape
        Verify CopilotKit /copilotkit endpoint responds (not 404/415)
        Verify no stale cache (page reload produces same state)

      AI-Eng Lens (Coupling Invariants):
        Change company selector → verify all 4 panels update
        Verify status bar metrics match actual agent count/iterations
        Verify stage badge reflects current pipeline state

      Design Lens (Visual Quality):
        Font size >= 11px on all text elements
        No text truncation (scrollWidth <= clientWidth)
        No element overflow at current viewport
        Chart titles describe insights, not chart types
        Tooltip viewport containment (all 4 bounds pass)

    Classify each issue:
      severity:   CRITICAL | HIGH | MEDIUM | LOW
      category:   data | api | coupling | design | console | performance
      element:    <component name>
      symptom:    <what's wrong>
      hypothesis: <root cause>

    ── Phase 2: Fix Loop (per issue, severity-first) ───────
    while OPEN issues with severity >= HIGH:
      issue = pop highest-severity OPEN issue

      reproduce:
        Confirm symptom still present in current DOM state

      diagnose:
        Classify: data bug? display bug? coupling bug? config bug?
        Trace to root file: server/*.ts or src/components/*.tsx

      fix:
        Apply minimal upstream fix (code edit)
        Wait for HMR/server restart

      interaction-test:
        Golden path: default state renders correctly
        Coupling path: state change propagates to downstream elements
        Regression check: other panels still render correctly

      visual-check:
        Screenshot + read the panel
        Confirm fix visually verified (not just code-correct)

      if verified:
        close issue, record fix
      else:
        iterate (max 3 attempts per issue, then mark DEFERRED)

    ── Phase 3: DQI Computation ────────────────────────────
    Run all 7 dimension checks
    Compute composite DQI
    Apply karpathy ratchet: DQI must >= previous cycle's DQI
      If regression: revert last fix, log warning
      If improvement: lock gain

    ── Convergence Check ───────────────────────────────────
    if zero CRITICAL/HIGH issues AND DQI >= 0.90:
      CONVERGED → exit loop
    else:
      continue to next cycle (re-discover — fixes may introduce new issues)

  if not converged after MAX_VERIFY_CYCLES:
    Emit DQI breakdown + open issues to chat
    Proceed to ANSWER with warning
```

## Issue Severity Rules

| Severity | Definition | Examples |
|----------|-----------|---------|
| CRITICAL | Dashboard unusable or shows wrong data | Blank panel, JS crash, data mismatch |
| HIGH | Feature broken or major visual defect | Console error, tooltip clipped, chart type mismatch |
| MEDIUM | UX inconsistency, design violation | Font size < 11px, missing hover state, label overlap |
| LOW | Cosmetic, aspirational | Subtle color, animation, polish |

## Interaction Test Suite

These tests run on every verify cycle. Each is a Playwright/CDP script.

### T1: Panel Render Completeness
```
For each panel slot (0-3):
  Assert: canvas or SVG element exists within the panel
  Assert: canvas has non-zero dimensions (width > 0, height > 0)
  Assert: no error overlay visible
```

### T2: Console Health
```
Collect all console messages since last navigation
Assert: 0 messages with level "error"
Assert: 0 unhandled promise rejections
Warning-level messages: catalog but don't fail
```

### T3: Company Selector Coupling
```
Record current panel state (screenshot hash)
Change company selector to a different company
Wait for state update (stage badge changes from 'idle')
Assert: all 4 panels respond to the change (or show loading state)
Revert to original company
Assert: panels return to original state (no stale state)
```

### T4: Status Bar Accuracy
```
Extract status bar values: agent count, iterations, PQI pass rate, stage
Compare against actual state:
  agent count == state.agents.length
  stage == state.stage
  If stage == 'done': wall clock shows a real number (not --)
```

### T5: Sidebar Chat Functional (DOM + Visual)
```
Assert: chat input textbox exists and is enabled
Assert: "Control Room" title visible
Assert: initial message present ("Ask me to analyze...")
Assert: Send button exists (may be disabled until text entered)

VISUAL BOUNDS (not DOM-only):
  Assert: textarea bounding rect is within viewport (top >= 0, bottom <= viewportH)
  Assert: textarea is not clipped by any ancestor with overflow:hidden
  Assert: textarea dimensions >= 100px wide, >= 20px tall
  Assert: textarea is within sidebar-area bounds (not pushed below by layout)

NOTE: DOM presence is NOT sufficient. CopilotKit's sidebar uses position:fixed
internally — embedding it in a grid cell can cause elements to exist in the DOM
but be visually clipped or pushed off-screen. This test MUST verify visual
accessibility, not just element existence.
```

### T8: Visual Bounds Verification
```
For each interactive element:
  [company-selector, stage-badge, status-bar, chat-input, sidebar-header, panels 0-3]

  Assert: element exists in DOM
  Assert: element has non-zero dimensions (width > 0, height > 0)
  Assert: element bounding rect is within viewport
  Assert: element is not clipped by any ancestor with overflow:hidden

This test exists because DOM/console checks are insufficient.
An element can pass every DOM check while being completely invisible
to the user (zero-width container chain, overflow clipping, fixed
positioning pushing content off-screen). Visual bounds verification
is the only reliable way to confirm the user can actually see and
interact with UI elements.

Severity: CRITICAL for interactive elements (chat input, selectors)
          HIGH for display elements (panels, status bar, header)
          MEDIUM for informational elements (stage badge)
```

### T6: Design Token Consistency
```
For each panel:
  Extract computed font-family from chart text elements
  Assert: contains 'Inter' or system-ui fallback
  Extract color values from chart series
  Assert: all colors are from Okabe-Ito palette or design token set
  Extract background color
  Assert: matches --bg or --surface token
```

### T7: A2UI Surface Validation
```
For each panel slot:
  Assert: A2uiSurface component mounted (check for a2ui data attributes or component tree)
  Assert: EChartsPanel component rendered within surface
  Assert: ReactECharts instance present with non-empty option
```

## State Emissions

The VERIFY stage emits state deltas to keep the frontend informed:

```typescript
// Stage transition
{ op: 'replace', path: '/stage', value: 'verifying' }

// Per-cycle DQI update
{ op: 'add', path: '/dqi', value: { score: 0.87, dimensions: {...}, cycle: 1 } }

// Issue catalog (for potential UI display)
{ op: 'add', path: '/verifyIssues', value: [...] }

// On convergence
{ op: 'replace', path: '/stage', value: 'answering' }
```

## Types

Add to `server/types.ts`:

```typescript
interface DqiDimensions {
  completeness: number;
  accuracy: number;
  fidelity: number;
  consistency: number;
  interactivity: number;
  consoleHealth: number;
  performance: number;
}

interface DashboardDqi {
  score: number;
  dimensions: DqiDimensions;
  cycle: number;
  issues: VerifyIssue[];
}

interface VerifyIssue {
  id: string;
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  category: 'data' | 'api' | 'coupling' | 'design' | 'console' | 'performance';
  element: string;
  symptom: string;
  hypothesis: string;
  status: 'OPEN' | 'CLOSED' | 'DEFERRED';
  fix?: string;
}

// Update ControlRoomState
interface ControlRoomState {
  // ... existing fields ...
  stage: '...' | 'verifying' | '...';
  dqi?: DashboardDqi;
  verifyIssues?: VerifyIssue[];
}
```

## Karpathy Ratchet on DQI

The ratchet ensures DQI never regresses across verify cycles:

```
cycle 1: DQI = 0.72 (3 CRITICAL, 2 HIGH)     → fix cycle
cycle 2: DQI = 0.85 (0 CRITICAL, 1 HIGH)      → fix cycle
cycle 3: DQI = 0.91 (0 CRITICAL, 0 HIGH)      → CONVERGED

If cycle 3 had DQI = 0.83 (regression from 0.85):
  → revert cycle 3 fixes
  → try different fix strategy
  → re-compute DQI
```

The ratchet log is appended to `spec.json` under `ratchetLog.verify`:
```json
{
  "verify_cycle_1": { "dqi": 0.72, "issues": 5 },
  "verify_cycle_2": { "dqi": 0.85, "issues": 1 },
  "verify_cycle_3": { "dqi": 0.91, "issues": 0 }
}
```

## Relationship to Build Stage

| Aspect | Build (Stage 5) | Verify (Stage 6.5) |
|--------|-----------------|-------------------|
| **Scope** | Single panel ECharts config | Entire rendered dashboard |
| **Quality metric** | PQI (6 pillars) | DQI (7 dimensions) |
| **Eval method** | DOM + Vision on config JSON | Playwright on live DOM |
| **Fix target** | ECharts option object | Any file (server, client, CSS) |
| **Convergence** | PQI >= 0.85 per panel | DQI >= 0.90 + zero CRITICAL/HIGH |
| **Ratchet** | Per-panel, per-iteration | Per-dashboard, per-cycle |
| **Self-healing** | Revert to best config | Revert last code fix |

## Implementation Order

1. Add types (DqiDimensions, DashboardDqi, VerifyIssue) to `server/types.ts`
2. Add 'verifying' to ControlRoomState.stage union
3. Create `server/verify.ts` — the verify ralph loop
4. Create `server/dqi.ts` — DQI computation from Playwright results
5. Create `server/interaction-tests.ts` — T1-T7 test suite
6. Wire into orchestrator.ts between COMPOSE and ANSWER
7. Update spec.json with verify stage parameters
8. Update frontend to display DQI in StatusBar
