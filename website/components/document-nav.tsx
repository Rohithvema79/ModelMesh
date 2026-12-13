import Link from 'next/link';
import { documentSlugs, documents, type DocumentSlug } from '../lib/documentation';

export function DocumentNav({ current }: { current?: DocumentSlug }) {
  return <nav className="doc-side" aria-label="Documentation topics">
    <h2><Link href="/docs">Documentation index</Link></h2>
    <ul>{documentSlugs.map((slug) => (
      <li key={slug}><Link href={'/docs/' + slug} aria-current={current === slug ? 'page' : undefined}>{documents[slug][0]}</Link></li>
    ))}</ul>
  </nav>;
}
