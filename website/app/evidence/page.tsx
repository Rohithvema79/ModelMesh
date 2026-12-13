import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeading } from '../../components/page-heading';

export const metadata: Metadata = { title: 'Technical evidence', description: 'ModelMesh alpha test results, validation matrix and the isolated hybrid execution experiment.' };

const results = [
  ['Runtime test suite', 'Verified', '181 tests passed in Phase 6, including the opt-in read-only Codex quota case.'],
  ['Windows release lifecycle', 'Verified', 'Clean offline install, adding a skill, reproducible packages, upgrade, repair, rollback and uninstall.'],
  ['Parallel project coordination', 'Simulated', 'Fixture workers executed a stock project, surfaced a contract mismatch, recovered the failed task and integrated validated work.'],
  ['Codex subscription', 'Partially verified', 'Read-only account and rate windows were observed on Windows. Phase 5 verified one explicitly approved native Codex skill turn.'],
  ['Claude subscription and telemetry', 'Pending', 'Fixture checks exercise normalization and routing. Live eligible account and fresh subscription telemetry remain pending.'],
  ['Linux and macOS installation', 'Pending', 'Prepared as manifest targets. Actual host installation remains pending.'],
  ['Automatic subscription-only cross-provider execution', 'Pending', 'The documented alpha workflow uses user-mediated handover when both subscriptions qualify.'],
  ['Comparative live performance and measured quota savings', 'Pending', 'Matched runs and attributable provider usage evidence are still required.'],
  ['Commercial authorization and redistribution', 'Pending', 'Provider authorization and the owner’s redistribution license decision are open.'],
];

export default function Evidence() {
  return <div className="shell interior">
    <PageHeading title="Technical evidence" description="What Phase 6 verified, what used fixtures, and what still needs live validation." />
    <div className="prose-doc">
      <div className="callout"><strong>181 passing automated runtime tests</strong> in the Phase 6 validation report. Windows release maintenance passed in an isolated offline installation.</div>
      <h2>Validation matrix</h2>
      <div className="table-wrap">
        <table className="evidence-table">
          <thead><tr><th scope="col">Capability</th><th scope="col">Status</th><th scope="col">Evidence</th></tr></thead>
          <tbody>{results.map(([capability, status, evidence]) => (
            <tr key={capability}><th scope="row">{capability}</th>
              <td className={'status status-' + (status === 'Partially verified' ? 'partial' : status.toLowerCase())}>{status}</td>
              <td>{evidence}</td></tr>
          ))}</tbody>
        </table>
      </div>
      <h2>Isolated hybrid-billing experiment</h2>
      <p>A separate technical experiment used a paid Claude API worker because an eligible Claude subscription was unavailable. The experiment measured concurrency and reached successful integration. Its adapter and paid execution path remained outside the production subscription-only baseline.</p>
      <ul>
        <li><strong>18.713 seconds</strong> of worker process overlap.</li>
        <li><strong>15.543 seconds</strong> of reported provider activity overlap.</li>
        <li>Claude initially returned a plan. A separately approved repair turn supplied the backend.</li>
        <li>A local correction to the acceptance harness was required before successful final integration.</li>
        <li>Recorded Claude API cost <strong>$0.021189</strong>.</li>
      </ul>
      <p>Source material for these figures is the Phase 6 release-readiness report and its recorded experiment results.</p>
      <p><Link href="/compatibility">Provider and platform compatibility</Link> · <Link href="/docs/known-limitations">Known limitations</Link></p>
    </div>
  </div>;
}
