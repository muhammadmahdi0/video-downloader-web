import { NextRequest, NextResponse } from 'next/server';
import { fetchInfo } from '@/lib/ytdlp';
export const runtime = 'nodejs';
export const maxDuration = 60;
export async function POST(req: NextRequest) {
  try {
    const { url, cookies, referer } = await req.json();
    if (!url || typeof url !== 'string') return NextResponse.json({ error: 'URL is required' }, { status: 400 });
    const info = await fetchInfo(url, cookies, referer);
    return NextResponse.json(info);
  } catch (e: any) {
    return NextResponse.json({ error: e.message || 'Failed to fetch data' }, { status: 500 });
  }
}
