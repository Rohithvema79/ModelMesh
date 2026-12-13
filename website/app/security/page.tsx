import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeading } from '../../components/page-heading';

export const metadata: Metadata = { title: 'Security', description: 'ModelMesh local permissions, worker isolation, artifact integrity and diagnostics.' };

export default function Security() {
  return <div className="shell interior">
    <PageHeading title="Security" description="Local permissions, scoped workspaces and reviewed integration." />
    <div className="prose-doc max-w-3xl">
      <h2>Account and billing controls</h2>
      <p>Provider probes fail closed when eligibility cannot be established. Subscription execution requires fresh validated quota and eligible billing. The user keeps control of native approvals, cancellation and provider sign-in.</p>
      <h2>Workspace isolation and review</h2>
      <p>Work packets scope file ownership and record shared contract hashes. ModelMesh checks result identity and artifacts, rejects unsafe paths and changes outside the assigned scope, and validates isolated Git candidates before integrating them.</p>
      <p>Reviewed acceptance code runs with local Git and Node permissions. Keep native permissions enabled and isolate untrusted code at the operating-system level.</p>
      <h2>Release integrity</h2>
      <p>Verify package sizes and SHA-256 hashes against a trusted manifest. The alpha is unsigned. The offline installer disables npm lifecycle scripts, stages separate version slots and keeps a prior slot for rollback.</p>
      <h2>Local history</h2>
      <p>Protect the local state directory with your OS account permissions. Diagnostic exports contain allowlisted fields and are written only on explicit request.</p>
      <p><Link href="/privacy">Privacy</Link> · <Link href="/downloads">Release package integrity</Link></p>
    </div>
  </div>;
}
