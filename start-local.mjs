import { existsSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { basename, join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { randomBytes } from 'node:crypto';

const root = fileURLToPath(new URL('.', import.meta.url));
const backend = join(root, 'backend');
const children = new Set();
const windows = process.platform === 'win32';
let closing = false;

function stop(code) {
  if (closing) return;
  closing = true;
  for (const child of children) {
    if (windows && child.pid) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else child.kill();
  }
  process.exit(code);
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

async function probe(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(4000) });
    return { ok: response.ok, body: await response.json().catch(() => null) };
  } catch { return null; }
}

async function service(label, url, accepts, launch) {
  const existing = await probe(url);
  if (existing && accepts(existing)) return;
  if (existing) throw new Error(label + ': cổng đang chạy một phiên bản khác. Hãy đóng terminal cũ của dịch vụ này rồi mở lại AIOral.');
  console.log('Đang mở ' + label + '…');
  const [exe, args, cwd] = launch();
  const child = spawn(exe, args, { cwd, stdio: 'inherit', windowsHide: true });
  children.add(child);
  child.on('error', e => { console.error(label, e.message); stop(1); });
  child.once('exit', (code) => { children.delete(child); console.error(label + ' đã dừng.', code); stop(1); });
  for (let n = 0; n < 120; n++) {
    if (accepts(await probe(url))) return;
    await wait(1000);
  }
  throw new Error(label + ' chưa sẵn sàng. Xem thông báo phía trên.');
}

function python(cwd, alternate) {
  const suffix = windows ? '.venv/Scripts/python.exe' : '.venv/bin/python';
  const interpreter = [join(cwd, suffix), alternate && join(alternate, suffix)].find(p => p && existsSync(p));
  if (!interpreter) throw new Error('Chưa có môi trường Python cho ' + cwd);
  return interpreter;
}

async function main() {
  process.chdir(root);
  process.loadEnvFile(join(root, '.env.local'));
  process.env.AI_SERVICE_TOKEN ||= randomBytes(32).toString('hex');
  process.env.AIORAL_EMBED_WORKER = '1';
  const asr = join(backend, 'src/ai-service');
  const reading = join(root, 'cheating-api');
  const asrUrl = new URL(process.env.AI_SERVICE_URL || 'http://127.0.0.1:8001');
  const readingUrl = new URL(process.env.READING_API_URL || 'http://127.0.0.1:8002');
  const port = process.env.PORT || '4000';
  const api = process.env.BACKEND_URL || ('http://127.0.0.1:' + port);
  process.env.BACKEND_URL = api;
  const webUrl = 'http://localhost:3000';
  async function startPython(label, url, check, cwd, alternate) {
    await service(label, new URL('/health', url), check, () => {
      if (!['127.0.0.1','localhost'].includes(url.hostname)) throw new Error('Dịch vụ chưa sẵn sàng: ' + url.origin);
      return [python(cwd, alternate), ['-m','uvicorn','app.main:app','--host','127.0.0.1','--port',url.port || '80'], cwd];
    });
  }
  await startPython('nhận dạng giọng nói', asrUrl, r => r?.body?.service === 'faster-whisper', asr,
    resolve(root, '../..', basename(root), 'backend/src/ai-service'));
  await startPython('chấm bản ghi âm', readingUrl, r => r?.body?.status === 'ok' && !r.body.service, reading);
  const ready = r => r?.body?.data?.gradingWorker === true;
  await service('backend và worker', new URL('/api/health', api), ready, () => {
    const build = spawnSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.build.json'], { cwd: backend, stdio: 'inherit' });
    if (build.status !== 0) throw new Error('Backend biên dịch chưa thành công.');
    return [process.execPath, ['dist/backend/src/main.js'], backend];
  });
  await service('web', webUrl + '/backend-api/health', ready, () => [process.execPath,
    ['node_modules/next/dist/bin/next', 'dev', '--port', '3000'], root]);
  console.log('AIOral sẵn sàng: ' + webUrl);
  if (windows && process.argv.includes('--open')) spawn('explorer.exe', [webUrl], { stdio: 'ignore', windowsHide: true }).unref();
}
main().catch(error => { console.error(error.message); stop(1); });
