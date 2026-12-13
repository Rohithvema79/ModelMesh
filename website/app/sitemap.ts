import type { MetadataRoute } from 'next';
import { documentSlugs } from '../lib/documentation';
import { siteUrl } from '../lib/site';

export default function sitemap(): MetadataRoute.Sitemap {
  return ['', 'downloads', 'docs', 'evidence', 'compatibility', 'privacy', 'security',
    ...documentSlugs.map((slug) => 'docs/' + slug),
  ].map((path) => ({ url: new URL(path, siteUrl).href }));
}
