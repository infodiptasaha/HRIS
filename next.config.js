/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // MongoDB driver uses some Node APIs not needed in client bundles;
  // the App Router's server-component boundary already keeps it server-only.
  // No special webpack config needed for Phase 1.
};

module.exports = nextConfig;
