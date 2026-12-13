import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeading } from '../../components/page-heading';

export const metadata: Metadata = { title: 'Privacy', description: 'Where ModelMesh data stays and what the product website handles.' };

export default function Privacy() {
  return <div className="shell interior">
    <PageHeading title="Privacy" description="ModelMesh orchestration and project state stay on your workstation." />
    <div className="prose-doc max-w-3xl">
      <h2>Website</h2>
      <p>The site serves product information, documentation and package metadata. The simulator calculates recommendations in your browser from illustrative values. It requires no account, credentials, payment, analytics or provider requests.</p>
      <h2>Runtime</h2>
      <p>The local runtime stores project state and diagnostic history under your chosen local state directory. Sign in to providers through their official clients and review the data those clients receive. ModelMesh has no background diagnostics upload.</p>
      <h2>Diagnostic exports</h2>
      <p>You can explicitly write a local export from an allowlist of diagnostic fields. The export omits credentials, private prompts, source files, identities and absolute paths. Review the file before sharing.</p>
      <p><Link href="/security">Security controls and boundaries</Link></p>
    </div>
  </div>;
}
