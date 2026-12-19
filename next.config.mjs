/** @type {import('next').NextConfig} */
const nextConfig = {
  output: process.env.NEXT_EXPORT ? 'export' : 'standalone',
  images: { unoptimized: true },
  serverExternalPackages: ['@ffmpeg-installer/ffmpeg'],
  outputFileTracingIncludes: {
    '/api/**': ['./bin/yt-dlp', './node_modules/@ffmpeg-installer/**/*'],
  },
};
export default nextConfig;
