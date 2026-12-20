/**
 * My-Lover 便携版 · server / stop 共用的小工具
 * 只使用 Node.js 内置模块，不需要 npm install。
 */
import http from 'node:http';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const APP_ID = 'my-lover-portable';

/** 运行信息可能落在这两个目录（优先包内 runtime，写不了就退回系统临时目录）。 */
export function runtimeCandidates(portableDir) {
  return [path.join(portableDir, 'runtime'), path.join(os.tmpdir(), 'my-lover-portable')];
}

/** 读取正在运行（或上次运行残留）的 server.json。 */
export function readServerInfo(portableDir) {
  for (const dir of runtimeCandidates(portableDir)) {
    const file = path.join(dir, 'server.json');
    try {
      const info = JSON.parse(readFileSync(file, 'utf8'));
      if (info && info.app === APP_ID) return { info, file, dir };
    } catch {
      /* 没有文件或内容损坏：继续找下一个 */
    }
  }
  return null;
}

/** 进程是否还活着（Windows 下用 signal 0 探测）。 */
export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

/** 极简 HTTP GET（带超时），用于健康检查和优雅关闭。 */
export function httpGet(url, timeoutMs = 1200) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    let req;
    try {
      req = http.get(url, { timeout: timeoutMs }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
          if (body.length > 65536) {
            try {
              req.destroy();
            } catch {}
            done(null);
          }
        });
        res.on('end', () => done({ status: res.statusCode, body }));
        res.on('error', () => done(null));
      });
    } catch {
      done(null);
      return;
    }
    req.on('timeout', () => {
      try {
        req.destroy();
      } catch {}
      done(null);
    });
    req.on('error', () => done(null));
  });
}
