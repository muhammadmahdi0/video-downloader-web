import { NextRequest, NextResponse } from 'next/server';
import { downloadToBuffer, streamDownload, needsProcessing, outputName, parseCommandArgs, DownloadOptions } from '@/lib/ytdlp';
export const runtime = 'nodejs';
export const maxDuration = 60;
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const opts: DownloadOptions = body;
    if (!opts.url) return NextResponse.json({ error: 'URL is required' }, { status: 400 });
    if (opts.type === 'command') {
      opts.commandArgs = parseCommandArgs(body.command || '');
    }
    const disposition = (name: string) =>
      "attachment; filename*=UTF-8''" + encodeURIComponent(name);
    if (!needsProcessing(opts)) {
      const stream = await streamDownload(opts);
      const ext = body.ext || (opts.type === 'audio' ? 'm4a' : 'mp4');
      return new Response(stream, {
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': disposition(outputName(opts, ext)),
        },
      });
    }
    const { data, filename, contentType } = await downloadToBuffer(opts);
    return new Response(new Uint8Array(data), {
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(data.length),
        'Content-Disposition': disposition(filename),
      },
    });
  } catch (e: any) {
    return NextResponse.json({ error: e.message || 'Download failed' }, { status: 500 });
  }
}
