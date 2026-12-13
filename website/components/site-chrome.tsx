import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';
import { githubUrl, navigation } from '../lib/site';

export function Brand() {
  return <Link className="brand" href="/" aria-label="ModelMesh home">
    <svg width="24" height="25" viewBox="0 0 24 25" fill="none" aria-hidden="true">
      <path d="M12 2.5 21 7.5v10l-9 5-9-5v-10zM12 2.5v20M3 7.5l18 10M21 7.5l-18 10" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
      <circle cx="12" cy="12.5" r="2" fill="currentColor" />
    </svg>
    <span>ModelMesh<span className="brand-period">.</span></span>
  </Link>;
}

export function Header() {
  return <header className="site-header">
    <div className="shell nav-inner">
      <Brand />
      <nav aria-label="Main navigation" className="main-nav">
        {navigation.map(({ href, label }) => <Link href={href} key={href}>{label}</Link>)}
        {githubUrl && <a href={githubUrl}>GitHub <ArrowUpRight size={13} /></a>}
      </nav>
    </div>
  </header>;
}

export function Footer() {
  return <footer className="site-footer">
    <div className="shell footer-inner">
      <div><Brand /><p>Local-first orchestration for coding subscriptions.</p></div>
      <nav aria-label="Footer navigation">
        <Link href="/evidence">Evidence</Link>
        <Link href="/compatibility">Compatibility</Link>
        <Link href="/security">Security</Link>
        <Link href="/privacy">Privacy</Link>
      </nav>
    </div>
  </footer>;
}
