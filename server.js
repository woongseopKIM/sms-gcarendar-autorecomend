// 내 PC에서만 접속하는 서버: node server.js
import { createServer } from 'node:http';
import { exec } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from './src/store.js';
import { createActions } from './src/actions.js';
import { toCsv } from './src/files.js';

const root = dirname(fileURLToPath(import.meta.url));
import { parseEnv } from 'node:util';
import { existsSync, readFileSync } from 'node:fs';
const file=join(root,'.env');
const env=existsSync(file)?parseEnv(readFileSync(file,'utf8')):{};
const PORT = Number(env.PORT) || 4322;
// Keep private data outside the checkout, including on a fresh clone.
const dir=join(root,'..', 'ScheduleGoogle-private');
if(existsSync(join(root,'data','db.json'))) {
  throw Error('기존 data 폴더를 저장소 밖의 ScheduleGoogle-private 폴더로 옮겨 주세요. 기존 파일을 덮어쓰지 마세요.');
}
const app = createActions(openStore(dir), { env });

const FILES = {
  '/': ['index.html', 'text/html'],
  '/export.js': ['export.js', 'text/javascript'],
  '/app.js': ['app.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'],
};
const CSV = {
  '/template/roster.csv': ['명단양식.csv', [
    ['이름', '휴대폰', '미성년여부', '보호자이름', '보호자휴대폰', '사업명', '프로그램명', '역할', '소속', '동의여부', '메모'],
    ['예시학생(지우고 쓰세요)', '010-0000-0000', 'Y', '예시보호자', '010-0000-0001', '겨울캠프', '과학캠프', '참가자', '', 'Y', ''],
  ]],
};

const reply = (res, status, type, body, extra = {}) => {
  res.writeHead(status, {
    'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'", ...extra,
  });
  res.end(body);
};
const json = (res, status, data) => reply(res, status, 'application/json', JSON.stringify(data));

async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    if ((size += c.length) > 8e6) throw Object.assign(new Error('파일이 너무 큽니다.'), { user: true });
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

const server = createServer(async (req, res) => {
  try {
    // 다른 웹사이트가 이 서버를 호출하지 못하게 막는다
    const hosts = [`localhost:${PORT}`, `127.0.0.1:${PORT}`];
    const origin = req.headers.origin;
    if (!hosts.includes(req.headers.host) || (origin && !hosts.includes(origin.replace('http://', '')))) {
      return json(res, 403, { error: '허용되지 않은 접속입니다.' });
    }
    const path = new URL(req.url, 'http://x').pathname;

    if (req.method === 'GET') {
      if (path === '/auth/google') return reply(res, 302, 'text/plain', '', { Location: app.startAuth(`http://127.0.0.1:${PORT}/oauth/callback`) });
      if (path === '/oauth/callback') {
        await app.finishAuth(Object.fromEntries(new URL(req.url, 'http://x').searchParams));
        return reply(res, 302, 'text/plain', '', { Location: '/' });
      }
      if (path === '/api/state') return json(res, 200, app.state());
      if (Object.hasOwn(FILES,path)) return reply(res, 200, FILES[path][1], await readFile(join(root, 'public', FILES[path][0])));
      if (CSV[path]) {
        const [name, rows] = CSV[path];
        return reply(res, 200, 'text/csv', toCsv(rows), { 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}` });
      }
    }
    if (req.method === 'POST' && path.startsWith('/api/')) {
      if (!req.headers['content-type']?.startsWith('application/json')) return json(res, 415, { error: 'JSON만 받습니다.' });
      return json(res, 200, await app.run(path.slice(5), await readBody(req)));
    }
    json(res, 404, { error: '없는 주소입니다.' });
  } catch (e) {
    if (!e.user) console.error(e);
    json(res, e.user ? 400 : 500, { error: e.user ? e.message : `처리 중 오류가 났습니다: ${e.message}` });
  }
});

const url = `http://localhost:${PORT}`;
server.on('error', e => {
  console.error(e.code === 'EADDRINUSE' ? `이미 실행 중입니다. 브라우저에서 ${url} 을 여세요.` : e.message);
  process.exit(1);
});
server.listen(PORT, '127.0.0.1', () => {
  console.log(`실행 중: ${url}  (이 창을 닫으면 종료됩니다)`);
  if (process.argv.includes('--open')) exec(`start "" ${url}`);
});

// 1분마다 구글 캘린더 동기화
async function tick() {
  if (app.connected()) await app.run('sync').catch(e => console.error('동기화 실패:', e.message));
}
setInterval(tick, 60e3);
tick();
