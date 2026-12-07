import http from 'node:http';
import {isIPv4} from 'node:net';
import fs from 'node:fs';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {homedir, networkInterfaces} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {television, keys} from './tv.mjs';
import {uploadVideo, serveVideo} from './videos.mjs';

const configDir = join(homedir(), '.config', 'shop-tv-remote');
const tokenFile = join(configDir, 'access-key');
await mkdir(configDir, {recursive: true, mode: 0o700});
try {
  await writeFile(tokenFile, randomBytes(18).toString('base64url'), {mode: 0o600, flag: 'wx'});
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
}
const token = (await readFile(tokenFile, 'utf8')).trim();
const port = Number(process.env.TV_REMOTE_PORT ?? 8787);
const configPath = process.env.SHOP_APPLIANCE_CONFIG ??
  join(homedir(), '.config', 'shop-appliance-control', 'devices.json');
let configuredTvs = [];
try {
  const {devices} = JSON.parse(await readFile(configPath, 'utf8'));
  configuredTvs = Object.entries(devices).filter(([, device]) => device.kind === 'tv' && device.local_ip);
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
if (!configuredTvs.length) {
  if (!process.env.TV_REMOTE_HOST || !process.env.TV_REMOTE_NAME) {
    throw new Error('请先在 devices.json 中添加一台兼容的局域网电视。');
  }
  configuredTvs.push(['店内电视', {
    local_ip: process.env.TV_REMOTE_HOST, local_name: process.env.TV_REMOTE_NAME,
  }]);
}
const tvs = new Map(configuredTvs.map(([id, device], index) => {
  const host = (index === 0 ? process.env.TV_REMOTE_HOST : undefined) ?? device.local_ip;
  const name = (index === 0 ? process.env.TV_REMOTE_NAME : undefined) ?? device.local_name;
  if (!isIPv4(host) || !/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) || !name) {
    throw new Error('请配置电视的局域网 IPv4 地址和设备名称');
  }
  return [id, {id, label: '电视 ' + (index + 1), host, remote: television(host, name)}];
}));
const defaultTv = tvs.values().next().value;
const host = defaultTv.host;
const publicDir = fileURLToPath(new URL('./public/', import.meta.url));
const files = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/mobile': ['index.html', 'text/html; charset=utf-8'],
  '/icon-180.png': ['icon-180.png', 'image/png'],
  '/icon-192.png': ['icon-192.png', 'image/png'],
  '/icon-512.png': ['icon-512.png', 'image/png'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
};
const lan = Object.values(networkInterfaces()).flat().find((ip) =>
  ip?.family === 'IPv4' && !ip.internal && ip.address.split('.').slice(0, 3).join('.') === host.split('.').slice(0, 3).join('.'),
);
const bind = process.env.TV_REMOTE_BIND ?? lan?.address ?? '127.0.0.1';

function json(res, code, value) {
  res.writeHead(code, {'Content-Type': 'application/json; charset=utf-8'});
  res.end(JSON.stringify(value));
}

let commandQueue = Promise.resolve();
let waiting = 0;
let uploading = false;
const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Security-Policy', "default-src 'self'; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'");
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname;
  try {
    if (req.method === 'GET' && path === '/mobile.webmanifest') {
      const paired = url.searchParams.get('key') === token;
      const start = paired ? '/mobile#key=' + encodeURIComponent(token) : '/mobile';
      res.writeHead(200, {'Content-Type': 'application/manifest+json; charset=utf-8'});
      return res.end(JSON.stringify({
        id: '/mobile', name: '店内电视遥控器', short_name: '店内遥控器',
        lang: 'zh-CN', start_url: start, scope: '/', display: 'standalone',
        background_color: '#141821', theme_color: '#141821',
        icons: [192, 512].map((size) => ({
          src: '/icon-' + size + '.png', sizes: size + 'x' + size, type: 'image/png',
          purpose: 'any maskable',
        })),
      }));
    }
    if (req.method === 'GET' && Object.hasOwn(files, path)) {
      const [file, type] = files[path];
      res.writeHead(200, {'Content-Type': type});
      fs.createReadStream(join(publicDir, file)).pipe(res);
    } else if ((req.method === 'GET' || req.method === 'HEAD') && path.startsWith('/video/')) {
      return serveVideo(req, res, path.slice('/video/'.length));
    } else if (path.startsWith('/api/')) {
      if (req.headers['x-remote-key'] !== token) return json(res, 401, {error: '请用完整的遥控器链接打开'});
      if (req.method === 'GET' && path === '/api/tvs') {
        return json(res, 200, Array.from(tvs.values(), ({id, label, host}) => ({id, label, host})));
      }
      if (req.method === 'POST' && path === '/api/video') {
        if (uploading) return json(res, 429, {error: '已有一个视频在准备中'});
        uploading = true;
        try {
          const result = await uploadVideo(req);
          return json(res, result.error ? 400 : 200, result);
        } finally {
          uploading = false;
        }
      }
      const target = url.searchParams.has('tv') ? tvs.get(url.searchParams.get('tv')) : defaultTv;
      if (!target) return json(res, 404, {error: '未找到这台电视'});
      if (req.method === 'GET' && path === '/api/status') {
        return json(res, 200, {...await target.remote.status(), id: target.id});
      }
      if (req.method !== 'POST' || !path.startsWith('/api/key/')) return json(res, 404, {error: '接口不存在'});
      const key = path.split('/').pop();
      if (key !== 'cast' && !Object.hasOwn(keys, key)) return json(res, 400, {error: '未知按键'});
      if (waiting >= 8) return json(res, 429, {error: '按键太快，请稍等'});
      waiting++;
      const operation = commandQueue.then(() => target.remote.command(key));
      commandQueue = operation.catch(() => {});
      try {
        await operation;
        return json(res, 200, {accepted: true, id: target.id});
      } finally {
        waiting--;
      }
    } else {
      res.writeHead(404).end();
    }
  } catch (error) {
    json(res, 502, {error: error.message === 'fetch failed' ? '电视未连接，请检查电视和 Wi-Fi' : error.message});
  }
});
server.listen(port, bind, () => {
  console.log('TV remote listening at http://' + bind + ':' + port + '/');
});
