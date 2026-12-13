import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';
import { DocumentNav } from '../../components/document-nav';
import { PageHeading } from '../../components/page-heading';
import { documentSlugs, documents } from '../../lib/documentation';

export const metadata: Metadata = { title: 'Documentation', description: 'Install the ModelMesh alpha and learn how local routing, coordination and recovery work.' };

export default function Documentation() {
  return <div className="shell interior">
    <PageHeading title="Documentation" description="Install the alpha, check provider eligibility and learn how to run a local project." />
    <div className="docs-layout">
      <DocumentNav />
      <div className="prose-doc doc-index">
        {documentSlugs.map((slug) => <Link href={'/docs/' + slug} key={slug}>
          <b>{documents[slug][0]} <ArrowUpRight size={14} /></b>
          <span>{documents[slug][1]}</span>
        </Link>)}
      </div>
    </div>
  </div>;
}
