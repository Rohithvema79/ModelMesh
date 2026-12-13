import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeading } from '../../components/page-heading';

export const metadata: Metadata = { title: 'Compatibility', description: 'Verified platforms, eligible providers and execution modes for the ModelMesh alpha.' };

const rows = [
  ['Windows', 'Verified', 'Offline installation and maintenance on Windows with Node.js 26. The Node.js 24 matrix run is pending.'],
  ['Linux', 'Pending', 'Manifest target. Native installation and execution are pending validation.'],
  ['macOS', 'Pending', 'Manifest target. Native installation and execution are pending validation.'],
  ['Codex', 'Partially verified', 'Read-only eligible subscription quota telemetry was verified on Windows. One limited local native turn was separately approved. Commercial authorization remains pending.'],
  ['Claude Code', 'Partially verified', 'Skill installation and fixture-based parser checks passed. Eligible subscription telemetry is pending. The supported handover is through the official client under user control.'],
  ['Cross-provider subscription execution', 'Pending', 'Supported user-mediated handover requires two eligible subscriptions. Fully automatic native cross-provider execution is unverified.'],
];

export default function Compatibility() {
  return <div className="shell interior">
    <PageHeading title="Compatibility matrix" description="Platform and provider evidence for the current local alpha." />
    <div className="prose-doc">
      <div className="table-wrap">
        <table className="evidence-table">
          <thead><tr><th scope="col">Platform or capability</th><th scope="col">Status</th><th scope="col">Evidence</th></tr></thead>
          <tbody>{rows.map(([name, status, detail]) => <tr key={name}><th scope="row">{name}</th>
            <td className={'status status-' + (status === 'Partially verified' ? 'partial' : status.toLowerCase())}>{status}</td>
            <td>{detail}</td></tr>)}</tbody>
        </table>
      </div>
      <h2>Check eligibility before execution</h2>
      <p>Use the official Codex or Claude Code client. Cross-provider work requires two verified eligible subscriptions. For one eligible agent, obtain explicit consent or use plan-only mode.</p>
      <p><Link href="/docs/account-eligibility">Account eligibility</Link> · <Link href="/evidence">Technical evidence</Link></p>
    </div>
  </div>;
}
