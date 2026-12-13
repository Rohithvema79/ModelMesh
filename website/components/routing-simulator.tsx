'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowDownUp, ArrowRight, RotateCcw } from 'lucide-react';
import type { simulate } from '../lib/simulation';
import { initialScenario, type Scenario } from '../lib/simulation-scenario';

const reasons: Record<string, string> = {
  '300m_below_reserve': 'Five-hour reserve would be breached',
  '10080m_below_reserve': 'Weekly reserve would be breached',
  insufficient_context: 'Context requirement exceeds assumed capacity',
};
const decisions: Record<string, string> = {
  origin_ineligible: 'The initiating agent fails an eligibility check. The other agent clears both reserves and fits the task context.',
  meaningful_benefit: 'Both agents qualify. The delegate offers a meaningful improvement after accounting for handover.',
  benefit_below_threshold: 'The initiating agent qualifies. Delegating offers too little improvement after handover.',
  no_eligible_delegate: 'The initiating agent clears the reserve and context checks. The other agent is blocked.',
  no_eligible_provider: 'Both agents are blocked. Refresh quota observations after a reset or reduce the task’s context requirements.',
};
const ranges = {
  codex: [
    ['codexFive', 'Codex five-hour quota', '%', 0, 100, 1],
    ['codexWeek', 'Codex weekly quota', '%', 0, 100, 1],
    ['codexHours', 'Codex short reset', ' h', 0.25, 5, 0.25],
    ['codexDays', 'Codex weekly reset', ' d', 0.25, 7, 0.25],
  ],
  claude: [
    ['claudeFive', 'Claude five-hour quota', '%', 0, 100, 1],
    ['claudeWeek', 'Claude weekly quota', '%', 0, 100, 1],
    ['claudeHours', 'Claude short reset', ' h', 0.25, 5, 0.25],
    ['claudeDays', 'Claude weekly reset', ' d', 0.25, 7, 0.25],
  ],
} as const;
const providerLabel = (provider: string | null) => provider === 'codex' ? 'Codex' : 'Claude Code';

export function RoutingSimulator({ initialResult }: { initialResult: ReturnType<typeof simulate> }) {
  const root = useRef<HTMLDivElement>(null);
  const latest = useRef(initialScenario);
  const [scenario, setScenario] = useState(initialScenario);
  const [result, setResult] = useState(initialResult);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!root.current) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      void import('../lib/simulation').catch(() => {});
    }, { rootMargin: '480px' });
    observer.observe(root.current);
    return () => observer.disconnect();
  }, []);

  function evaluate(next: Scenario) {
    latest.current = next;
    setScenario(next);
    setFailed(false);
    if (next === initialScenario) {
      setResult(initialResult);
      return;
    }
    void import('../lib/simulation').then(({ simulate }) => {
      if (latest.current === next) setResult(simulate(next));
    }).catch(() => {
      if (latest.current === next) setFailed(true);
    });
  }

  const update = <K extends keyof Scenario,>(key: K, value: Scenario[K]) => evaluate({ ...latest.current, [key]: value });
  const decision = result.action === 'defer' ? 'Defer this task' :
    (result.action === 'keep' ? 'Keep with ' : 'Route to ') + providerLabel(result.provider);

  return (
    <div className="simulator" ref={root}>
      <div className="simulator-controls">
        <div className="simulator-top"><b>Quota scenario</b><button type="button" className="text-button" onClick={() => evaluate(initialScenario)}><RotateCcw size={14} /> Reset inputs</button></div>
        <div className="provider-inputs">
          {(['codex', 'claude'] as const).map((provider) => (
            <fieldset key={provider} className={'provider-input ' + provider}>
              <legend><span />{providerLabel(provider)}</legend>
              {ranges[provider].map(([key, title, unit, min, max, step]) => (
                <Range key={key} label={title} id={key} value={scenario[key]} unit={unit} min={min} max={max} step={step}
                  update={(value) => update(key, value)} />
              ))}
            </fieldset>
          ))}
        </div>
        <div className="task-inputs">
          <label className="select-control">Task complexity
            <select value={scenario.complexity} onChange={(event) => update('complexity', event.currentTarget.value as Scenario['complexity'])}>
              <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option>
            </select>
          </label>
          <Range id="context" label="Required input context" value={scenario.context} unit="k tokens" min={4} max={220} step={4}
            update={(value) => update('context', value)} />
        </div>
      </div>
      <div className="simulator-output">
        <div className="output-title"><ArrowRight size={17} /> ModelMesh recommendation</div>
        <div role="status" aria-atomic="true">
          <h3>{decision}</h3>
          <p>{failed ? 'The planner could not load. Reload this page to retry.' : decisions[result.reason]}</p>
        </div>
        <ul className="candidate-list">
          {result.candidates.map((candidate) => (
            <li key={candidate.provider}>
              <b>{providerLabel(candidate.provider)}</b>
              <span className={candidate.eligible ? 'eligible' : 'blocked'}>
                {candidate.eligible ? 'Eligible in this scenario' : candidate.reasons.map((reason) => reasons[reason] ?? 'Ineligible').join(' · ')}
              </span>
            </li>
          ))}
        </ul>
        <div className="fixed-split">
          <div className="output-title"><ArrowDownUp size={16} /> Fixed 50/50 split</div>
          <p>Assigns half to each agent regardless of reserves, context fit or handover cost. A blocked assignment can hold up both halves.</p>
        </div>
      </div>
      <p className="simulator-note">Runs the ModelMesh advisory planner with synthetic quotas, reset times and context assumptions. Percentages belong to each provider’s own limits. This demo uses no accounts, credentials or model turns.</p>
    </div>
  );
}

function Range({ label, id, value, unit, min, max, step, update }: {
  label: string; id: string; value: number; unit: string; min: number; max: number; step: number; update: (value: number) => void;
}) {
  return <div className="range-control">
    <div><label htmlFor={id}>{label}</label><span>{value}{unit}</span></div>
    <input type="range" id={id} value={value} min={min} max={max} step={step} aria-valuetext={value + unit}
      onChange={(event) => update(Number(event.currentTarget.value))} />
  </div>;
}
