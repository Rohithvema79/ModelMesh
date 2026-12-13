import type { NextConfig } from 'next';

const config: NextConfig = {
  poweredByHeader: false,
  distDir: process.env.MODELMESH_WEBSITE_DIST_DIR || '.next',
  turbopack: { root: process.cwd() },
};

export default config;
