'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Pause, Play, RotateCcw } from 'lucide-react';
import { orchestrationFrame, phases, prompt } from '../lib/orchestration';

const branchLeft = 'M250 100 V116 Q250 126 235 126 H105 Q90 126 90 140 V162';
const branchRight = 'M250 100 V116 Q250 126 265 126 H395 Q410 126 410 140 V162';
const returnLeft = 'M90 224 V235 Q90 245 105 245 H250 V255';
const returnRight = 'M410 224 V235 Q410 245 395 245 H250 V255';
const network = 'M250 0 V34 ' + branchLeft + ' ' + branchRight + ' M90 224 V235 Q90 245 105 245 H250 ' + returnRight;
const mesh = 'M250 42 L270 54 V77 L250 89 L230 77 V54 Z M250 42 V89 M230 54 L270 77 M270 54 L230 77';

export function OrchestrationHero() {
  const root = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const controls = useRef<{ pause: (paused: boolean) => void; replay: () => void }>(null);
  const [paused, setPaused] = useState(false);
  const id = useId();

  useEffect(() => {
    const element = root.current;
    const svg = svgRef.current;
    if (!element || !svg) return;

    const terminal = element.querySelector('[data-terminal-text]')!;
    const phaseLabel = element.querySelector('[data-phase-label]')!;
    const codex = svg.querySelector('[data-status="codex"]')!;
    const claude = svg.querySelector('[data-status="claude"]')!;
    const result = svg.querySelector('[data-integration]')!;
    const codexBar = svg.querySelector('[data-progress="codex"]')!;
    const claudeBar = svg.querySelector('[data-progress="claude"]')!;
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');

    let reduced = preference.matches;
    let inView = false;
    let manuallyPaused = false;
    let raf = 0;
    let elapsed = 0;
    let lastTick = 0;
    let lastStage = -1;
    let lastCount = -1;
    let previousCodexWidth = -1;
    let previousClaudeWidth = -1;
    let previousTime = 0;

    function render(time: number) {
      const frame = orchestrationFrame(time);
      if (frame.phaseIndex !== lastStage) {
        const stage = phases[frame.phaseIndex];
        phaseLabel.textContent = stage.phase;
        codex.textContent = stage.codex;
        claude.textContent = stage.claude;
        result.textContent = stage.result;
        element!.dataset.stage = String(frame.phaseIndex);
        lastStage = frame.phaseIndex;
      }
      if (frame.characters !== lastCount) {
        terminal.textContent = prompt.slice(0, frame.characters);
        lastCount = frame.characters;
      }
      if (frame.codexWidth !== previousCodexWidth) {
        codexBar.setAttribute('width', String(frame.codexWidth));
        previousCodexWidth = frame.codexWidth;
      }
      if (frame.claudeWidth !== previousClaudeWidth) {
        claudeBar.setAttribute('width', String(frame.claudeWidth));
        previousClaudeWidth = frame.claudeWidth;
      }
      if (frame.time < previousTime) svg!.setCurrentTime(0);
      previousTime = frame.time;
    }

    function tick(now: number) {
      // The first queued frame can carry a timestamp from before the resume event.
      elapsed += Math.max(0, now - lastTick);
      lastTick = Math.max(lastTick, now);
      render(elapsed);
      raf = requestAnimationFrame(tick);
    }

    function sync() {
      const running = inView && !document.hidden && !manuallyPaused && !reduced;
      element!.dataset.running = String(running);
      if (running && !raf) {
        lastTick = performance.now();
        svg!.unpauseAnimations();
        raf = requestAnimationFrame(tick);
      } else if (!running) {
        cancelAnimationFrame(raf);
        raf = 0;
        svg!.pauseAnimations();
      }
    }

    function restart() {
      elapsed = 0;
      lastTick = performance.now();
      svg!.setCurrentTime(0);
      render(reduced ? 12_000 : elapsed);
      sync();
    }

    function preferenceChanged() {
      reduced = preference.matches;
      restart();
    }

    const observer = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting;
      sync();
    });
    observer.observe(element);
    document.addEventListener('visibilitychange', sync);
    preference.addEventListener('change', preferenceChanged);
    controls.current = {
      pause(value) { manuallyPaused = value; sync(); },
      replay() { manuallyPaused = false; restart(); },
    };
    restart();

    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      document.removeEventListener('visibilitychange', sync);
      preference.removeEventListener('change', preferenceChanged);
      controls.current = null;
    };
  }, []);

  return (
    <div className="orchestration" ref={root} data-stage="5" data-running="false">
      <p className="sr-only">Illustrated workflow. ModelMesh receives a coding request, checks quota and dependencies, routes example frontend and backend work to two eligible agents, and verifies the combined result.</p>
      <div className="orchestration-graphic" aria-hidden="true">
        <div className="terminal-input">
          <span className="terminal-prompt">❯</span>
          <span data-terminal-text>{prompt}</span><span className="terminal-cursor" />
        </div>
        <svg ref={svgRef} className="orchestration-network" viewBox="0 0 500 280">
          <defs>
            <linearGradient id={id + '-mesh'} x1="0" y1="0" x2="1" y2="1">
              <stop stopColor="#8879ff" /><stop offset="1" stopColor="#c5b8ff" />
            </linearGradient>
          </defs>
          <path className="network-base" d={network} />
          <path className="network-stream" d={network} strokeDasharray="4 8" />
          <g className="network-particles incoming">
            <Particle path={branchLeft} cycle="2.2s" color="#c5b8ff" />
            <Particle path={branchRight} cycle="2.6s" color="#edaa7e" />
          </g>
          <g className="network-particles outgoing">
            <Particle path={returnLeft} cycle="2.2s" color="#63d8a0" />
            <Particle path={returnRight} cycle="2.6s" color="#edaa7e" />
          </g>
          <g className="mesh-core">
            <circle className="mesh-ring" cx="250" cy="65" r="51" fill="none" stroke="#8879ff" strokeOpacity=".2" strokeWidth="1.3" />
            <circle cx="250" cy="65" r="39" fill="#1c1937" stroke="#a195ff" strokeWidth="1.5" />
            <path d={mesh} fill="none" stroke={'url(#' + id + '-mesh)'} strokeWidth="1.35" />
            {[[250, 42], [270, 54], [230, 77], [250, 65]].map(([x, y]) =>
              <circle className="mesh-node" key={x + ':' + y} cx={x} cy={y} r={y === 65 ? 4.3 : 2.9} fill="#b5a9ff" />)}
            <text className="mesh-name" x="250" y="118" textAnchor="middle" letterSpacing="1.5">MODELMESH</text>
          </g>
          <Worker name="Codex" provider="codex" x={16} />
          <Worker name="Claude Code" provider="claude" x={336} />
          <g className="integration-node">
            <rect x="176" y="255" width="148" height="23" rx="5" fill="#1c2030" stroke="#53526e" />
            <text x="250" y="267" dominantBaseline="middle" textAnchor="middle" data-integration>{phases[5].result}</text>
          </g>
        </svg>
        <p className="orchestration-phase" data-phase-label>{phases[5].phase}</p>
      </div>
      <div className="hero-actions">
        <button type="button" className="replay-button" onClick={() => { controls.current?.replay(); setPaused(false); }}>
          <RotateCcw size={15} aria-hidden="true" /> Replay orchestration
        </button>
        <button type="button" className="pause-button" aria-label={paused ? 'Resume orchestration' : 'Pause orchestration'} onClick={() => {
          controls.current?.pause(!paused);
          setPaused(!paused);
        }}>
          {paused ? <Play size={16} aria-hidden="true" /> : <Pause size={16} aria-hidden="true" />}
        </button>
      </div>
      <p className="hero-note">Illustrated workflow · Provider assignments vary with quota and task fit.</p>
    </div>
  );
}

function Particle({ path, cycle, color }: { path: string; cycle: string; color: string }) {
  return <circle r="2.8" fill={color}><animateMotion path={path} dur={cycle} repeatCount="indefinite" /></circle>;
}

function Worker({ name, provider, x }: { name: string; provider: 'codex' | 'claude'; x: number }) {
  return (
    <g className={'worker-card ' + provider}>
      <rect className="worker-surface" x={x} y="162" width="148" height="62" rx="9" />
      <circle className="worker-dot" cx={x + 15} cy="179" r="3" />
      <text className="worker-name" x={x + 25} y="183">{name}</text>
      <text className="worker-status" x={x + 13} y="199" data-status={provider}>{phases[5][provider]}</text>
      <rect className="worker-track" x={x + 13} y="208" width="122" height="3" rx="1.5" />
      <rect className="worker-progress" x={x + 13} y="208" width="122" height="3" rx="1.5" data-progress={provider} />
    </g>
  );
}
