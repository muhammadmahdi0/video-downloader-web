/** @type {import('next').NextConfig} */
const nextConfig = {
  serverExternalPackages: ['@ffmpeg-installer/ffmpeg'],
  outputFileTracingIncludes: {
    '/api/**': ['./bin/yt-dlp', './node_modules/@ffmpeg-installer/**/*'],
  },
};
export default nextConfig;
