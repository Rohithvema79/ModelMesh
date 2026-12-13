import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isValidElement } from 'react';
import { CopyCommand } from '../../../components/copy-command';
import { DocumentNav } from '../../../components/document-nav';
import { PageHeading } from '../../../components/page-heading';
import { documentSlugs, documents, isDocumentSlug } from '../../../lib/documentation';

type Route = { params: Promise<{ slug: string }> };
export const dynamicParams = false;

export function generateStaticParams() {
  return documentSlugs.map((slug) => ({ slug }));
}

export async function generateMetadata({ params }: Route): Promise<Metadata> {
  const { slug } = await params;
  if (!isDocumentSlug(slug)) notFound();
  const [title, description] = documents[slug];
  return { title, description };
}

export default async function Document({ params }: Route) {
  const { slug } = await params;
  if (!isDocumentSlug(slug)) notFound();
  const [title, description] = documents[slug];
  const markdown = await readFile(join(process.cwd(), 'content', slug + '.md'), 'utf8');

  return <div className="shell interior">
    <div className="docs-layout pt-14">
      <DocumentNav current={slug} />
      <article className="docs-content">
        <PageHeading label="Documentation" title={title} description={description} />
        <div className="prose-doc">
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={{
            a: ({ href, children }) => href?.startsWith('/') ? <Link href={href}>{children}</Link> : <a href={href}>{children}</a>,
            pre: ({ children }) => {
              if (isValidElement<{ className?: string; children?: string }>(children)
                && children.props.className === 'language-command' && typeof children.props.children === 'string') {
                return <CopyCommand command={children.props.children.trimEnd()} />;
              }
              return <pre>{children}</pre>;
            },
          }}>{markdown}</ReactMarkdown>
        </div>
      </article>
    </div>
  </div>;
}
