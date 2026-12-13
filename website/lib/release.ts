import manifest from '../data/release-manifest.json' with { type: 'json' };

export const release = manifest;
const bundle = manifest.artifacts.find(({ kind, file }) =>
  kind === 'offline-bundle' && file === manifest.installation.bundle);
if (!bundle) throw new Error('The release manifest is missing its offline installer bundle.');
export const offlineBundle = bundle;
export const windowsSetup = manifest.artifacts.find(({ kind }) => kind === 'windows-setup');

export function localDownloadsEnabled(headers: Headers) {
  return process.env.MODELMESH_LOCAL_DOWNLOADS === '1' && !process.env.VERCEL
    && /^127\.0\.0\.1(?::\d+)?$/.test(headers.get('host') ?? '');
}

export function artifactName(file: string) {
  return file.split('/').at(-1)!;
}
