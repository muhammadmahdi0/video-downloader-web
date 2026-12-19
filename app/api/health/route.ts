import { NextResponse } from 'next/server';
import { ytdlpVersion, ffmpegPath } from '@/lib/ytdlp';
export const runtime = 'nodejs';
export const maxDuration = 60;
export async function GET() {
  return NextResponse.json({ ok: true, ytdlp: await ytdlpVersion(), ffmpeg: Boolean(ffmpegPath()) });
}
