import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { artifactName, localDownloadsEnabled, windowsSetup } from '../../../lib/release';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ filename: string }> }) {
  if (!localDownloadsEnabled(request.headers)) return new Response(null, { status: 404 });

  const { filename } = await params;
  if (!windowsSetup || artifactName(windowsSetup.file) !== filename) return new Response(null, { status: 404 });

  try {
    const bytes = await readFile(resolve(process.cwd(), '..', 'release', windowsSetup.file));
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (bytes.length !== windowsSetup.bytes || digest !== windowsSetup.sha256) throw new Error('Artifact integrity mismatch');

    return new Response(new Uint8Array(bytes), {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(bytes.length),
        'Content-Disposition': 'attachment; filename="' + filename + '"',
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch {
    return new Response('This release artifact is unavailable or failed integrity verification.', { status: 503 });
  }
}
