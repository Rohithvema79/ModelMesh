import type { Metadata } from 'next';
import Link from 'next/link';
import { headers } from 'next/headers';
import { Download } from 'lucide-react';
import { PageHeading } from '../../components/page-heading';
import { artifactName, localDownloadsEnabled, release, windowsSetup } from '../../lib/release';

export const metadata: Metadata = { title: 'Downloads', description: 'Download the ModelMesh local alpha Windows setup wizard and install the shared runtime and provider skills.' };
const integer = new Intl.NumberFormat('en-US');

export default async function Downloads() {
  const local = localDownloadsEnabled(await headers());
  const filename = windowsSetup && artifactName(windowsSetup.file);
  const canDownload = local && filename;

  return <div className="shell interior">
    <PageHeading label={'Local alpha · ' + release.version} title="ModelMesh for Windows"
      description="Set up the shared runtime and your choice of Codex or Claude Code skills in one offline wizard." />
    <div className="prose-doc download-panel">
      {!canDownload && <p className="callout" id="download-restriction">{local
        ? 'The Windows installer is unavailable for this local build.'
        : 'Public downloads are disabled. Distribution is pending release authorization and licensing.'}</p>}
      {canDownload ? <a className="primary-link" href={'/artifacts/' + filename} download>
        <Download size={16} aria-hidden="true" /> Download ModelMesh
      </a> : <button type="button" className="primary-link" aria-describedby="download-restriction" disabled>
        <Download size={16} aria-hidden="true" /> Download ModelMesh
      </button>}
      <section aria-labelledby="install-heading">
        <h2 id="install-heading">Install ModelMesh</h2>
        <p>For Windows 11 on x64 or Arm64. This alpha installer was tested on Windows 11 x64.</p>
        <ol>
          <li>Download and double-click <code>ModelMesh-Setup.exe</code>.</li>
          <li>Review your system checks. Setup checks for Node.js 24 or newer with npm, Git, and available disk space.</li>
          <li>Choose Codex, Claude Code, or both. Review the installation location and approve the changes.</li>
          <li>When Setup completes, open or restart your coding client and sign in there with an eligible subscription.</li>
        </ol>
        <p>This local alpha executable is unsigned. Windows may show a security warning or block it under your device’s policy. Verify the source and checksum before opening it.</p>
        <p><Link href="/docs/installation">Full installation guide</Link> · <Link href="/compatibility">Compatibility matrix</Link></p>
      </section>
      {windowsSetup && <details className="download-integrity">
        <summary>Installer size and checksum</summary>
        <p><code>{filename}</code> · {integer.format(windowsSetup.bytes)} bytes</p>
        <p>SHA-256 <code>{windowsSetup.sha256}</code></p>
        <Link href="/security">Integrity and security</Link>
      </details>}
    </div>
  </div>;
}
