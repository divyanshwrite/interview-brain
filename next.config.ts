import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // The connectors are Bun scripts, not part of the Next build graph.
  outputFileTracingExcludes: { '*': ['./connectors/**', './brain/**', './evals/**'] },
};

export default nextConfig;
