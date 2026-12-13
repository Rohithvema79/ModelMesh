import type { Metadata } from 'next';
import { GeistSans } from 'geist/font/sans';
import { GeistMono } from 'geist/font/mono';
import { Footer, Header } from '../components/site-chrome';
import { description, siteUrl } from '../lib/site';
import './globals.css';

export const metadata: Metadata = {
  metadataBase: siteUrl,
  title: { default: 'ModelMesh · Local-first coding orchestration', template: '%s · ModelMesh' },
  description,
  applicationName: 'ModelMesh',
  openGraph: { type: 'website', siteName: 'ModelMesh', title: 'ModelMesh · One prompt. Multiple minds.', description, images: [{ url: '/share.png', width: 1200, height: 630, alt: 'ModelMesh. One prompt. Multiple minds.' }] },
  twitter: { card: 'summary_large_image', title: 'ModelMesh · One prompt. Multiple minds.', description, images: ['/share.png'] },
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={GeistSans.variable + ' ' + GeistMono.variable}>
      <body>
        <a className="skip-link" href="#main-content">Skip to content</a>
        <Header />
        <main id="main-content" tabIndex={-1}>{children}</main>
        <Footer />
      </body>
    </html>
  );
}
