import {createReadStream, createWriteStream} from 'node:fs';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';

const maxSize = 500 * 1024 * 1024;
const expiry = 2 * 60 * 60 * 1000;
const supported = new Set(['video/mp4', 'video/quicktime', 'video/webm', 'video/x-m4v']);
const files = new Map();

export async function uploadVideo(req) {
  const type = req.headers['content-type'];
  const hintedSize = Number(req.headers['content-length']);
  if (!supported.has(type) || !(hintedSize > 0 && hintedSize <= maxSize)) {
    req.resume();
    return {error: '请选 500 MB 以内的 MP4、MOV、M4V 或 WebM 视频'};
  }
  const dir = await mkdtemp(join(tmpdir(), 'shop-tv-video-'));
  const path = join(dir, 'video');
  const id = randomBytes(18).toString('base64url');
  let size = 0;
  const limit = new Transform({
    transform(chunk, _encoding, callback) {
      size += chunk.length;
      if (size > maxSize) callback(new Error('视频超过 500 MB'));
      else callback(null, chunk);
    },
  });
  try {
    await pipeline(req, limit, createWriteStream(path, {mode: 0o600, flags: 'wx'}));
  } catch (error) {
    await rm(dir, {recursive: true, force: true});
    throw error;
  }
  files.set(id, {path, type, size, dir});
  setTimeout(() => {
    files.delete(id);
    rm(dir, {recursive: true, force: true}).catch(() => {});
  }, expiry).unref();
  return {url: '/video/' + id};
}

export function serveVideo(req, res, id) {
  const video = files.get(id);
  if (!video) return res.writeHead(404).end();
  res.setHeader('Content-Type', video.type);
  res.setHeader('Accept-Ranges', 'bytes');
  const range = req.headers.range;
  let start = 0;
  let end = video.size - 1;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (match?.[1]) {
      start = Number(match[1]);
      if (match[2]) end = Math.min(Number(match[2]), end);
    } else if (match?.[2]) {
      start = Math.max(0, video.size - Number(match[2]));
    } else {
      return res.writeHead(416, {'Content-Range': 'bytes */' + video.size}).end();
    }
    if (start > end) return res.writeHead(416, {'Content-Range': 'bytes */' + video.size}).end();
    res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + video.size);
  }
  res.writeHead(range ? 206 : 200, {'Content-Length': end + 1 - start});
  if (req.method === 'HEAD') return res.end();
  pipeline(createReadStream(video.path, {start, end}), res).catch(() => res.destroy());
}
