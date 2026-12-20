#!/usr/bin/env node
/**
 * My-Lover 便携版 · 轻量静态服务器
 * ---------------------------------------------------------------
 * 只使用 Node.js 内置模块，不需要 npm install，不访问外网。
 *
 * 用法（由「打开生日礼物.vbs」自动调用，也可手动运行）：
 *   node.exe server.mjs                   启动并打开生日作品（默认）
 *   node.exe server.mjs --no-open         只启动，不打开浏览器（调试用）
 *   node.exe server.mjs --port=5180       指定首选端口（被占用时自动换）
 *
 * 路由：
 *   http://127.0.0.1:<端口>/...       → birthday/dist（Vite 使用根路径资源）
 *
 * 安全 / 稳定：
 *   - 只监听 127.0.0.1，不对局域网开放
 *   - 防路径穿越，只能访问两个 dist 目录内的文件
 *   - 重复启动检测：已有本项目的服务在跑时，只打开浏览器，不再起第二个进程
 *   - 运行信息写入 portable/runtime/server.json（pid / port / token），供关闭脚本精确停止
 */
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
  appendFileSync,
  statSync,
} from 'node:fs';
import { fileURLToPath } from 'node:url';
import { APP_ID, runtimeCandidates, readServerInfo, pidAlive, httpGet } from './shared.mjs';

const __filename = fileURLToPath(import.meta.url);
const portableDir = path.dirname(__filename);
const rootDir = path.resolve(portableDir, '..');

const APPS = {
  birthday: path.join(rootDir, 'birthday', 'dist'),
};

const HOST = '127.0.0.1';
const PREFERRED_PORT = 5175;
const PORT_TRIES = 25;

/* ------------------------------------------------------------------ *
 * 参数
 * ------------------------------------------------------------------ */
const argv = process.argv.slice(2);
function argValue(name, fallback) {
  const item = argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!item) return fallback;
  const eq = item.indexOf('=');
  return eq === -1 ? true : item.slice(eq + 1);
}
const noOpen = argv.includes('--no-open');
const wantPort = Number.parseInt(String(argValue('port', '0') || '0'), 10) || 0;

/* ------------------------------------------------------------------ *
 * 运行目录 & 日志（包内 portable/runtime，写不了则用系统临时目录）
 * ------------------------------------------------------------------ */
function ensureRuntimeDir() {
  for (const dir of runtimeCandidates(portableDir)) {
    try {
      mkdirSync(dir, { recursive: true });
      const probe = path.join(dir, '.write-test');
      writeFileSync(probe, 'ok');
      unlinkSync(probe);
      return dir;
    } catch {
      /* 换下一个目录 */
    }
  }
  return path.join(os.tmpdir(), 'my-lover-portable');
}
const runtimeDir = ensureRuntimeDir();
const infoFile = path.join(runtimeDir, 'server.json');
const logFile = path.join(runtimeDir, 'server.log');
const LOG_MAX = 320 * 1024;

function log(message) {
  const line = `[${new Date().toISOString()}] ${message}\n`;
  try {
    if (existsSync(logFile) && statSync(logFile).size > LOG_MAX) writeFileSync(logFile, '');
    appendFileSync(logFile, line);
  } catch {}
  try {
    process.stdout.write(line);
  } catch {}
}

/* ------------------------------------------------------------------ *
 * 状态
 * ------------------------------------------------------------------ */
let serverRef = null;
let currentPort = 0;
let token = '';
let shuttingDown = false;
const startedAt = new Date().toISOString();

/* ------------------------------------------------------------------ *
 * MIME
 * ------------------------------------------------------------------ */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.pdf': 'application/pdf',
};

/* ------------------------------------------------------------------ *
 * 小工具
 * ------------------------------------------------------------------ */
function appUrl(port) {
  return `http://127.0.0.1:${port}/`;
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function notFound(res) {
  try {
    if (!res.headersSent) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    }
    res.end('404 Not Found');
  } catch {}
}

function cleanupInfo() {
  try {
    if (existsSync(infoFile)) {
      const info = JSON.parse(readFileSync(infoFile, 'utf8'));
      if (info && info.app === APP_ID && info.pid === process.pid) unlinkSync(infoFile);
    }
  } catch {}
}

/** 用系统默认浏览器打开网址（Windows 用 cmd /c start，其他平台兜底）。 */
function openBrowser(url) {
  log(`opening browser: ${url}`);
  try {
    if (process.platform === 'win32') {
      const child = spawn('cmd.exe', ['/d', '/c', 'start', '', url], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.on('error', (err) => log(`open browser failed: ${err.message}`));
      child.unref();
    } else if (process.platform === 'darwin') {
      const child = spawn('open', [url], { detached: true, stdio: 'ignore' });
      child.on('error', () => {});
      child.unref();
    } else {
      const child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
      child.on('error', () => {});
      child.unref();
    }
  } catch (err) {
    log(`open browser exception: ${err && err.message ? err.message : err}`);
  }
}

/* ------------------------------------------------------------------ *
 * 静态文件
 * ------------------------------------------------------------------ */
function serveStatic(req, res, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    notFound(res);
    return;
  }
  if (decoded.includes('\0')) {
    notFound(res);
    return;
  }

  let rel = decoded.replace(/^\/+/, '');
  if (rel === '' || rel.endsWith('/')) rel += 'index.html';

  const base = APPS.birthday;
  const filePath = path.resolve(base, rel);

  // 防路径穿越：解析后必须在对应 dist 目录之内
  if (filePath !== base && !filePath.startsWith(base + path.sep)) {
    notFound(res);
    return;
  }

  let stat;
  try {
    stat = statSync(filePath);
  } catch {
    notFound(res);
    return;
  }
  if (!stat.isFile()) {
    notFound(res);
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const headers = {
    'Content-Type': type,
    'Content-Length': stat.size,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
  };
  res.writeHead(200, headers);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = createReadStream(filePath);
  stream.on('error', () => {
    try {
      res.destroy();
    } catch {}
  });
  stream.pipe(res);
}

/* ------------------------------------------------------------------ *
 * 请求处理
 * ------------------------------------------------------------------ */
function handler(req, res) {
  const started = Date.now();
  const ua = String((req.headers && req.headers['user-agent']) || '').replace(/\s+/g, ' ').slice(0, 70);
  let pathname = '/';
  try {
    const u = new URL(req.url || '/', `http://${HOST}`);
    pathname = u.pathname;

    // 健康检查（重复启动检测 / 关闭脚本使用）
    if (pathname === '/__my_lover_health') {
      sendJson(res, 200, { app: APP_ID, pid: process.pid, port: currentPort, startedAt });
      log(`access GET /__my_lover_health 200`);
      return;
    }

    // 优雅关闭（需要本次运行随机生成的 token）
    if (pathname === '/__my_lover_shutdown') {
      if (u.searchParams.get('token') !== token) {
        sendJson(res, 403, { ok: false });
        log(`access GET /__my_lover_shutdown 403`);
        return;
      }
      sendJson(res, 200, { ok: true });
      log(`access GET /__my_lover_shutdown 200`);
      setTimeout(() => shutdown('remote request'), 80);
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      log(`access ${req.method} ${pathname} 405`);
      return;
    }

    serveStatic(req, res, pathname);
    const isBrowser = /Chrome|Edg|Firefox|Safari|HeadlessChrome|OPR/.test(ua);
    log(`access ${req.method} ${res.statusCode} ${pathname} ${Date.now() - started}ms${isBrowser ? ' | ' + ua : ''}`);
  } catch (err) {
    log(`request error ${pathname}: ${err && err.stack ? err.stack : err}`);
    try {
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Internal Server Error');
    } catch {}
  }
}

/* ------------------------------------------------------------------ *
 * 端口 & 启动
 * ------------------------------------------------------------------ */
function canListen(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.unref();
    probe.once('error', () => resolve(false));
    probe.listen(port, HOST, () => probe.close(() => resolve(true)));
  });
}

async function pickPort() {
  if (wantPort > 0 && (await canListen(wantPort))) return wantPort;
  for (let i = 0; i < PORT_TRIES; i++) {
    const p = PREFERRED_PORT + i;
    if (await canListen(p)) return p;
  }
  return await new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, HOST, () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

function listenOn(port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => reject(err);
    serverRef.once('error', onError);
    serverRef.listen(port, HOST, () => {
      serverRef.removeListener('error', onError);
      resolve();
    });
  });
}

function writeInfo(port) {
  const info = {
    app: APP_ID,
    pid: process.pid,
    port,
    url: appUrl(port),
    token,
    startedAt,
    node: process.version,
    exe: process.execPath,
  };
  writeFileSync(infoFile, JSON.stringify(info, null, 2), 'utf8');
  return info;
}

function shutdown(reason, code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`stopping (${reason})`);
  cleanupInfo();
  try {
    if (serverRef) {
      serverRef.close();
      if (typeof serverRef.closeAllConnections === 'function') serverRef.closeAllConnections();
    }
  } catch {}
  setTimeout(() => process.exit(code), 150);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGHUP', () => shutdown('SIGHUP'));
process.on('exit', () => cleanupInfo());
process.on('uncaughtException', (err) => log(`uncaughtException: ${err && err.stack ? err.stack : err}`));
process.on('unhandledRejection', (err) => log(`unhandledRejection: ${err && err.stack ? err.stack : err}`));

/* ------------------------------------------------------------------ *
 * 重复启动检测
 * ------------------------------------------------------------------ */
async function findExisting() {
  const hit = readServerInfo(portableDir);
  if (!hit) return null;
  const { info } = hit;
  if (!pidAlive(info.pid)) return null;
  const res = await httpGet(`http://127.0.0.1:${info.port}/__my_lover_health`, 1000);
  if (!res || res.status !== 200) return null;
  try {
    const health = JSON.parse(res.body);
    if (health.app === APP_ID && health.pid === info.pid) return info;
  } catch {}
  return null;
}

/* ------------------------------------------------------------------ *
 * main
 * ------------------------------------------------------------------ */
async function main() {
  for (const [name, dir] of Object.entries(APPS)) {
    if (!existsSync(path.join(dir, 'index.html'))) {
      log(`missing ${name} build: ${dir}`);
      // 仍然尝试启动，但把错误写进日志，方便排查
    }
  }

  const existing = await findExisting();
  if (existing) {
    const url = appUrl(existing.port);
    log(`already running (pid ${existing.pid}, port ${existing.port}) -> ${url}`);
    if (!noOpen) openBrowser(url);
    await new Promise((r) => setTimeout(r, 250));
    process.exit(0);
  }

  token = crypto.randomBytes(16).toString('hex');
  serverRef = http.createServer(handler);

  let port = await pickPort();
  let listened = false;
  for (let attempt = 0; attempt < 5 && !listened; attempt++) {
    try {
      await listenOn(port);
      listened = true;
    } catch (err) {
      log(`listen ${port} failed (${err && err.code ? err.code : err}), retrying`);
      port = await pickPort();
    }
  }
  if (!listened) {
    log('could not bind any port');
    process.exit(1);
  }
  currentPort = port;

  writeInfo(port);
  log(`My-Lover portable server started`);
  log(`  pid=${process.pid} port=${port} node=${process.version}`);
  log(`  birthday=${APPS.birthday}`);
  log(`  open=${appUrl(port)}`);

  if (!noOpen) setTimeout(() => openBrowser(appUrl(port)), 120);
}

main().catch((err) => {
  log(`fatal: ${err && err.stack ? err.stack : err}`);
  try {
    cleanupInfo();
  } catch {}
  process.exit(1);
});
