import Link from 'next/link';
import { ArrowDown, ArrowRight, ArrowUpRight, CircleCheck, Command, Cpu, Download, GitBranch, HardDrive, Layers3, Network, ShieldCheck } from 'lucide-react';
import { EngineDiagram } from '../components/engine-diagram';
import { OrchestrationHero } from '../components/orchestration-hero';
import { RoutingSimulator } from '../components/routing-simulator';
import { release } from '../lib/release';
import { simulate } from '../lib/simulation';
import { initialScenario } from '../lib/simulation-scenario';

const faq = [
  ['Which accounts can I use?', 'Eligible paid Codex and Claude Code subscriptions through their official clients. Two eligible accounts are required for cross-provider execution. A single eligible agent requires your explicit approval.'],
  ['Does ModelMesh add API charges?', 'The production workflow exclusively uses eligible coding subscriptions. API-billed accounts, free accounts, third-party accounts and unknown billing are excluded. There is no automatic paid fallback.'],
  ['Can ModelMesh automatically run both agents today?', 'The supported cross-provider alpha workflow is user-mediated in the official clients when both subscriptions qualify. Fully automatic subscription-only cross-provider execution remains unverified.'],
  ['Can I preview a plan before running work?', 'Yes. Plan-only mode shows eligibility, quota, capacity and the proposed task assignments. It leaves implementation to a later approved step.'],
  ['Where can I get the alpha?', 'The current release is a local prerelease. The download center shows the release manifest, platform status and package checksums. Public distribution is pending authorization and licensing.'],
];

export default function Home() {
  return <>
    <section className="hero shell" aria-labelledby="hero-title">
      <div className="hero-copy">
        <p className="hero-eyebrow">The intelligent orchestration layer</p>
        <h1 id="hero-title">One prompt.<br /><span>Multiple minds.</span></h1>
        <p className="hero-support">Your AI subscriptions. Working together.<br />Intelligently routed. Locally coordinated.</p>
      </div>
      <OrchestrationHero />
      <div className="hero-meta">
        <Link href="/downloads"><span className="alpha-dot" /> Local alpha <span className="hero-version">{release.version}</span></Link>
        <a className="hero-scroll" href="#product" aria-label="Explore ModelMesh"><ArrowDown size={16} /></a>
      </div>
    </section>

    <section id="product" className="section shell intro">
      <p className="eyebrow"><Command size={15} /> ModelMesh</p>
      <div className="intro-grid">
        <h2>One local workflow for your coding subscriptions.</h2>
        <p>ModelMesh turns a development request into a plan, chooses eligible agents for individual tasks, and coordinates the results in Git. Your official coding clients keep control of account sign-in and native approvals.</p>
      </div>
    </section>

    <section className="section shell problem">
      <div>
        <p className="eyebrow"><Layers3 size={15} /> The problem</p>
        <h2>Available quota is only part of the picture.</h2>
      </div>
      <div className="problem-list">
        <div><b>Usage windows reset on different schedules.</b><p>A provider can have room in one window and too little reserve in the other.</p></div>
        <div><b>Tasks need different amounts of context.</b><p>A coding task can fit one agent’s assumed capacity and exceed the other’s.</p></div>
        <div><b>Parallel edits still have to fit together.</b><p>Dependencies, shared interfaces and integration checks determine when work can safely proceed.</p></div>
      </div>
    </section>

    <section className="section shell" id="routing-demo">
      <p className="eyebrow"><Cpu size={15} /> Interactive routing demo</p>
      <h2>See how the assignment changes.</h2>
      <p className="section-description">Adjust both providers’ remaining quota, reset times, and the task’s complexity or context needs.</p>
      <RoutingSimulator initialResult={simulate(initialScenario)} />
    </section>

    <section className="section shell engine">
      <div>
        <p className="eyebrow"><Network size={15} /> Agent selection</p>
        <h2>Intelligent Routing Engine</h2>
        <p>Chooses which eligible agent should handle a task. The engine checks short-term and weekly quota, time to reset, available context and task suitability. It uses comparable local history to predict consumption when evidence is available, preserves quotas in reserve and weighs the cost of handover.</p>
        <Link className="inline-link" href="/docs/routing">Explore routing <ArrowRight size={16} /></Link>
      </div>
      <EngineDiagram engine="routing" />
    </section>

    <section className="section shell engine">
      <div>
        <p className="eyebrow"><GitBranch size={15} /> Project execution</p>
        <h2>Coordination Engine</h2>
        <p>Determines how and when assigned tasks run. A dependency graph and shared API contracts let independent tasks proceed in isolated Git workspaces. ModelMesh verifies results against the plan, integrates accepted changes and restages failed tasks for bounded recovery.</p>
        <Link className="inline-link" href="/docs/project-coordination">Explore coordination <ArrowRight size={16} /></Link>
      </div>
      <EngineDiagram engine="coordination" />
    </section>

    <section className="section shell" id="how-it-works">
      <p className="eyebrow"><GitBranch size={15} /> Workflow</p>
      <h2>How ModelMesh works</h2>
      <div className="steps">
        <div><b>Plan the work</b><p>Describe the outcome in your coding client. Review the dependency graph, contracts and acceptance criteria.</p></div>
        <div><b>Assign eligible agents</b><p>Check quota and reserves. Open each staged assignment in the official client and review its native approvals.</p></div>
        <div><b>Verify and integrate</b><p>Import the work, review the changes and approve executable checks. Integrate accepted work in the isolated Git workspace.</p></div>
      </div>
    </section>

    <section className="section shell split-section">
      <div>
        <p className="eyebrow"><Download size={15} /> Installation</p>
        <h2>One runtime. Two skills.</h2>
        <p>Install the shared runtime with either skill and add the other later. The bundle requires Node.js {release.runtimeRequirements.node.replace('>=', '')} or later, npm, Git and the official client for each skill.</p>
        <Link className="inline-link" href="/docs/installation">Read the install guide <ArrowRight size={16} /></Link>
      </div>
      <div className="detail-panel">
        <div><b>Windows</b><span className="eligible"><CircleCheck size={15} /> Verified</span></div>
        <div><b>Linux</b><span>Validation pending</span></div>
        <div><b>macOS</b><span>Validation pending</span></div>
        <div><b>Codex & Claude Code</b><Link href="/compatibility">Compatibility <ArrowUpRight size={14} /></Link></div>
      </div>
    </section>

    <section className="section shell split-section">
      <div>
        <p className="eyebrow"><CircleCheck size={15} /> Technical evidence</p>
        <h2>What the alpha has verified.</h2>
        <p>Phase 6 recorded 181 passing runtime tests and verified Windows offline installation, upgrade, repair, rollback and uninstall. The evidence page records which provider and platform checks are still pending.</p>
        <Link className="inline-link" href="/evidence">View the validation matrix <ArrowRight size={16} /></Link>
      </div>
      <div className="stat-panel"><strong>181</strong><span>Passing runtime tests in Phase 6</span></div>
    </section>

    <section className="section shell split-section">
      <div>
        <p className="eyebrow"><ShieldCheck size={15} /> Privacy and security</p>
        <h2>Orchestration stays on your workstation.</h2>
      </div>
      <div>
        <p>Provider credentials stay with the official clients. Task state and reviews live locally. The website provides product information, release metadata and a browser-only routing demo.</p>
        <div className="link-pair"><Link className="inline-link" href="/privacy">Privacy <ArrowRight size={16} /></Link><Link className="inline-link" href="/security">Security <ArrowRight size={16} /></Link></div>
      </div>
    </section>

    <section className="section shell alpha-section">
      <div className="alpha-panel">
        <div>
          <p className="eyebrow"><HardDrive size={15} /> Local alpha · {release.version}</p>
          <h2>Inspect the current release.</h2>
          <p>Review package integrity, requirements and the remaining public release gates.</p>
        </div>
        <Link className="primary-link" href="/downloads">Download center <ArrowRight size={17} /></Link>
      </div>
    </section>

    <section className="section shell faq-section">
      <h2>Frequently asked questions</h2>
      <div className="faq">
        {faq.map(([question, answer]) => <details key={question}><summary>{question}</summary><p>{answer}</p></details>)}
      </div>
    </section>
  </>;
}
