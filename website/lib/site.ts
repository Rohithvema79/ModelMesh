export const description = 'ModelMesh plans, routes and coordinates coding work locally across eligible AI coding subscriptions. Explore the local alpha.';

export function resolveSiteUrl(env: Readonly<Record<string, string | undefined>>) {
  const deploymentDomain = env.VERCEL_PROJECT_PRODUCTION_URL || env.VERCEL_URL;
  const hosted = Boolean(env.VERCEL || deploymentDomain);
  const address = env.MODELMESH_SITE_URL || (deploymentDomain ? 'https://' + deploymentDomain : undefined);
  if (!address && hosted) throw new Error('Enable Vercel system environment variables or set MODELMESH_SITE_URL to the production origin.');

  const url = new URL(address ?? 'http://127.0.0.1:3000');
  const loopback = /^(?:localhost(?:\.|$)|127\.|\[::1\]$|0\.0\.0\.0$)/i.test(url.hostname);
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password ||
      (hosted && (url.protocol !== 'https:' || loopback))) {
    throw new Error('MODELMESH_SITE_URL must be a base origin, with public HTTPS on Vercel.');
  }
  return url;
}

export const siteUrl = resolveSiteUrl(process.env);

const github = process.env.MODELMESH_GITHUB_URL;
export const githubUrl = github && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/.test(github) ? github : undefined;

export const navigation = [
  { href: '/#how-it-works', label: 'How it works' },
  { href: '/downloads', label: 'Downloads' },
  { href: '/docs', label: 'Documentation' },
];
