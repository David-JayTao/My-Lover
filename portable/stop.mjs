#!/usr/bin/env node
/**
 * My-Lover 便携版 · 安全关闭本项目的服务器
 * ---------------------------------------------------------------
 * 不使用 taskkill /IM node.exe，也不会碰其他 Node 进程：
 *   1. 读取 portable/runtime/server.json 里的 pid / port / token
 *   2. 探测 /__my_lover_health，确认那确实是我们启动的服务
 *   3. 先请求 /__my_lover_shutdown 优雅退出；超时再按 pid 结束（仅当健康检查匹配）
 *   4. 进程已不在或不是我们的服务时，只清理陈旧状态文件，不杀任何进程
 *
 * 退出码：0 = 已关闭；3 = 没有在运行；1 = 出错
 */
import path from 'node:path';
import { existsSync, unlinkSync, appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { APP_ID, readServerInfo, pidAlive, httpGet } from './shared.mjs';

const __filename = fileURLToPath(import.meta.url);
const portableDir = path.dirname(__filename);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function removeFile(file) {
  try {
    if (existsSync(file)) unlinkSync(file);
  } catch {}
}

function note(message) {
  try {
    appendFileSync(path.join(portableDir, 'runtime', 'server.log'), `[${new Date().toISOString()}] stop: ${message}\n`);
  } catch {}
  console.log(message);
}

async function main() {
  const hit = readServerInfo(portableDir);
  if (!hit) {
    note('not-running (no server.json)');
    process.exit(3);
  }
  const { info, file } = hit;

  const healthRes = await httpGet(`http://127.0.0.1:${info.port}/__my_lover_health`, 1200);
  let ours = false;
  if (healthRes && healthRes.status === 200) {
    try {
      const health = JSON.parse(healthRes.body);
      ours = health.app === APP_ID && health.pid === info.pid;
    } catch {}
  }

  if (!ours) {
    // 服务没在监听，或端口已被别的程序占用：不要动任何进程，只清理残留文件
    removeFile(file);
    note(`not-running (stale state for pid ${info.pid} cleaned)`);
    process.exit(3);
  }

  // 先优雅关闭
  await httpGet(`http://127.0.0.1:${info.port}/__my_lover_shutdown?token=${encodeURIComponent(info.token)}`, 1200);
  for (let i = 0; i < 40; i++) {
    await sleep(100);
    if (!pidAlive(info.pid)) break;
  }

  // 超时兜底：确认此刻仍是我们的服务（或至少 pid 还活着）才按 pid 结束
  if (pidAlive(info.pid)) {
    try {
      process.kill(info.pid);
    } catch {}
    await sleep(300);
  }

  if (pidAlive(info.pid)) {
    note(`failed to stop pid ${info.pid}`);
    process.exit(1);
  }

  removeFile(file);
  note(`stopped pid ${info.pid}`);
  process.exit(0);
}

main().catch((err) => {
  note(`error: ${err && err.stack ? err.stack : err}`);
  process.exit(1);
});
