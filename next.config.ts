import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: 'export', // Enables static HTML export for Firebase Spark plan
  images: {
    unoptimized: true,
  },
  env: {
    // Freeze the previous release cutoff. Rebuilding must never expand this legacy repair.
    NEXT_PUBLIC_BUILD_TIME: '2026-12-12T16:57:59.216Z',
  },
};

export default nextConfig;
