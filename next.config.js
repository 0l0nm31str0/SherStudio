// next.config.js
/** @type {import('next').NextConfig} */
const nextConfig = {
  eslint: {
    // WARNING: disables ESLint during 'next build'
    ignoreDuringBuilds: true,
  },
  typescript: {
    // WARNING: allows builds even with type errors
    ignoreBuildErrors: true,
  },
};

module.exports = nextConfig;
