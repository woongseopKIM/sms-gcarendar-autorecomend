import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../src/store.js';
import { createActions } from '../src/actions.js';
import { computeTasks, relativeDay, normalizePhone } from '../src/logic.js';
import { decodeText, parseCsv, toCsv } from '../src/files.js';
import { parseEvent } from '../src/google.js';
import { writeDraft } from '../src/ai.js';

const NOW = Date.parse('2026-12-28T10:00:00+09:00');

const event = (id, date, extra = {}) => ({
  id, status: 'confirmed', summary: '과학캠프', location: '본관', description: '준비물: 필기도구',
  start: { dateTime: `${date}T09:00:00+09:00` }, end: { dateTime: `${date}T12:00:00+09:00` }, ...extra,
});

// 구글 응답을 흉내낸다. queue 에 events.list 응답을 차례로 넣는다
function fakeGoogle() {
  const queue = [], urls = [];
  const fetchImpl = async url => {
    urls.push(url);
    const reply = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
    if (url.includes('oauth2.googleapis.com')) return reply({ access_token: 'a', refresh_token: 'r', expires_in: 3600 });
    if (url.includes('calendarList')) return reply({ items: [{ id: 'cal', summary: '겨울캠프' }] });
    const next = queue.shift() || { items: [] };
    return next.status ? reply({ error: { message: 'gone' } }, next.status) : reply({ nextSyncToken: 'T' + urls.length, ...next });
  };
  return { queue, urls, fetchImpl };
}

async function setup({ events = [event('e1', '2026-12-31')], ai } = {}) {
  const google = fakeGoogle();
  const calls = [];
  const fakeAi = async info => {
    calls.push(info);
    if (ai) return ai(info);
    return { self: '{이름}님 AI', guardian: '{이름} 학생 보호자님 AI' };
  };
  const store = openStore(mkdtempSync(join(tmpdir(), 'cal-')));
  Object.assign(store.db.settings, { googleClientId: 'id', googleRefreshToken: 'r' });
  const app = createActions(store, { env:{GOOGLE_CLIENT_ID:'id',GOOGLE_CLIENT_SECRET:'SECRET',GEMINI_API_KEY:'sk-test'}, fetchImpl: google.fetchImpl, ai: fakeAi, now: () => NOW });
  google.queue.push({ items: events });
  const { id: projectId } = await app.run('saveProject', { name: '겨울캠프', type: '캠프', calendarId: 'cal' });
  const programId = store.db.programs[0]?.id;
  const child = await app.run('saveParticipant', { name: '김학생', phone: '01011112222', isMinor: true, guardianPhone: '01033334444' });
  if (programId) await app.run('setMember', { programId, participantId: child.id });
  return { app, store, google, calls, projectId, programId, scheduleId: store.db.schedules[0]?.id };
}

test('남은 날짜에 맞는 표현을 쓴다', () => {
  assert.deepEqual(['2026-12-28', '2026-12-29', '2026-12-31', '2027-01-18'].map(d => relativeDay('2026-12-28', d)),
    ['오늘', '내일', '3일 뒤', '1월 18일(월)']);
});

test('할 일: 해당 날짜에 생기고, 늦게 추가한 일정은 현재 단계만', () => {
  const db = extra => ({
    projects: [{ id: 'p', name: 'P' }], programs: [{ id: 'g', projectId: 'p', name: 'G' }],
    schedules: [{ id: 's', programId: 'g', ...extra }], done: {},
  });
  const now = { date: '2026-12-28', time: '09:00' };
  assert.deepEqual(computeTasks(db({ date: '2027-01-02', addedDate: '2026-12-01' }), now).filter(t => t.today).map(t => t.stage), ['D5']);
  assert.deepEqual(computeTasks(db({ date: '2026-12-30', addedDate: '2026-12-28' }), now).map(t => t.stage), ['D3']);
});

test('구글 일정 변환: 종일 일정, 시간대, 설명의 준비물', () => {
  const allDay = parseEvent({ summary: '캠프', start: { date: '2027-01-15' }, end: { date: '2027-01-18' }, description: '안내<br>준비물: 침낭' });
  assert.deepEqual([allDay.date, allDay.endDate, allDay.startTime, allDay.supplies], ['2027-01-15', '2027-01-17', '', '침낭']);
  const utc = parseEvent({ start: { dateTime: '2026-12-31T23:00:00Z' }, end: { dateTime: '2027-01-01T00:00:00Z' } });
  assert.deepEqual([utc.date, utc.startTime, utc.endTime], ['2027-01-01', '08:00', '09:00']);
});

test('동기화: 추가, 변경, 취소를 반영하고 변경분만 요청한다', async () => {
  const { app, store, google, scheduleId } = await setup();
  assert.equal(store.db.schedules[0].supplies, '필기도구');
  await app.run('setDone', { key: `${scheduleId}:D3`, done: true });

  google.queue.push({ items: [event('e1', '2027-01-05'), event('e2', '2027-01-09', { summary: '설명회' })] });
  await app.run('sync');
  assert.match(google.urls.at(-1), /syncToken=T/);
  assert.doesNotMatch(google.urls.at(-1), /timeMin/);
  assert.deepEqual(store.db.schedules.map(s => s.date), ['2027-01-05', '2027-01-09']);
  assert.deepEqual(store.db.done, {}); // 날짜가 바뀌면 완료 표시를 지운다

  google.queue.push({ items: [{ id: 'e1', status: 'cancelled' }] });
  await app.run('sync');
  assert.equal(store.db.schedules.length, 1);
  assert.equal(store.db.programs.length, 2); // 참여자가 있는 프로그램은 남는다
});

test('동기화: 410 이면 전체를 다시 읽고 참여자 배정은 남는다', async () => {
  const { app, store, google, programId } = await setup();
  google.queue.push({ status: 410 }, { items: [event('e9', '2027-01-08')] });
  await app.run('sync');
  assert.equal(store.db.schedules.length, 1);
  assert.ok(store.db.schedules[0].id.endsWith('e9'));
  assert.equal(store.db.members[0].programId, programId);
});

test('일정 제목을 바꾸면 참여자를 새 프로그램으로 옮길 수 있다', async () => {
  const { app, store, google, programId } = await setup();
  google.queue.push({ items: [event('e1', '2026-12-31', { summary: '과학캠프 2기' })] });
  await app.run('sync');
  const next = store.db.programs.find(p => p.name === '과학캠프 2기');
  await app.run('moveMembers', { from: programId, to: next.id });
  assert.equal(store.db.members[0].programId, next.id);
  assert.deepEqual(store.db.programs.map(p => p.name), ['과학캠프 2기']);
});

test('추천: 보호자를 함께 보여주고, AI에는 참여자 정보를 보내지 않는다', async () => {
  const { app, calls, scheduleId } = await setup();
  const result = await app.run('draft', { scheduleId, stage: 'D3' });
  assert.deepEqual(result.rows.map(r => [r.recipient, r.phone]), [['self', '01011112222'], ['guardian', '01033334444']]);
  assert.match(result.rows[1].text,/김학생 학생 보호자님 AI/);
  assert.match(result.generic.guardian,/보호자님 AI/);
  assert.match(result.solapi.guardian, /#\{이름\} 학생 보호자님/);
  assert.doesNotMatch(JSON.stringify(calls), /김학생|0101111|0103333/);
  await app.run('draft', { scheduleId, stage: 'D3' });
  assert.equal(calls.length, 1); // 저장한 초안을 다시 쓴다
});

test('추천: AI가 실패하면 기본 문구', async () => {
  const { app, store, scheduleId } = await setup({ ai: () => { throw new Error('키 없음'); } });
  const result = await app.run('draft', { scheduleId, stage: 'D3' });
  assert.equal(result.source, 'template');
  assert.match(result.texts.self, /3일 뒤 과학캠프/);
  assert.match(result.notice, /키 없음/);
  assert.deepEqual(store.db.drafts, {});
});

test('추천: 일정이 바뀌면 다시 만들고, 직접 고친 문구는 경고만 한다', async () => {
  const { app, google, calls, scheduleId } = await setup();
  await app.run('draft', { scheduleId, stage: 'D3' });
  google.queue.push({ items: [event('e1', '2026-12-31', { location: '별관' })] });
  await app.run('sync');
  await app.run('draft', { scheduleId, stage: 'D3' });
  assert.deepEqual(Object.keys(calls.at(-1)).sort(),['사업유형','안내구분']);
  assert.match((await app.run('draft',{scheduleId,stage:'D3'})).texts.self,/별관/);

  await app.run('saveDraft', { scheduleId, stage: 'D3', self: '고친 {이름}', guardian: '고친' });
  google.queue.push({ items: [event('e1', '2026-12-30')] });
  await app.run('sync');
  const result = await app.run('draft', { scheduleId, stage: 'D3' });
  assert.deepEqual([result.source, result.stale, calls.length], ['edited', true, 2]);
});

test('AI 호출: 응답 검사와 이름 형식', async () => {
  const client = reply => async(url,options)=>{
    assert.equal(options.headers['x-goog-api-key'],'k');
    assert.ok(!options.body.includes('개인정보테스트'));
    return {ok:true,json:async()=>({candidates:[reply]})};
  };
  const ok = { finishReason:'STOP', content:{parts:[{text:JSON.stringify({self:'{이름}님',guardian:'{이름} 학생 보호자님'})}]} };
  const draft = await writeDraft({ 안내구분: '일정 안내', 이름:'개인정보테스트' }, 'k', client(ok));
  assert.equal(draft.self,'{이름}님');
  await assert.rejects(writeDraft({}, 'k', client({ stop_reason: 'refusal', content: [] })), /형식 오류/);
  await assert.rejects(writeDraft({},'k',client({finishReason:'STOP',content:{parts:[{text:JSON.stringify({self:'이름없음',guardian:'예시'})}]}})),/이름 형식/);
});

test('구글 로그인: state 가 다르면 거부한다', async () => {
  const { app } = await setup();
  const url = new URL(app.startAuth('http://127.0.0.1:4321/oauth/callback'));
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  await assert.rejects(app.finishAuth({ code: 'c', state: 'wrong' }), /맞지 않습니다/);
  await app.finishAuth({ code: 'c', state: url.searchParams.get('state') });
});

test('CSV 미리보기는 저장하지 않고, 보호자 없는 미성년자는 오류다', async () => {
  const { app, store } = await setup();
  const data = Buffer.from('이름,휴대폰,미성년여부,보호자휴대폰,사업명,프로그램명\n가,1012345678,N,,새사업,새프로그램\n나,,Y,,,').toString('base64');
  const before = store.db.participants.length;
  const preview = await app.run('importCsv', { data });
  assert.deepEqual([preview.added, preview.errors.length, store.db.participants.length], [1, 1, before]);
  await app.run('importCsv', { data, commit: true });
  assert.equal(store.db.participants.at(-1).phone, '01012345678');
});

test('화면에는 키와 토큰을 내려보내지 않는다', async () => {
  const { app } = await setup();
  assert.equal(app.state().settings.geminiReady,true);
  assert.doesNotMatch(JSON.stringify(app.state()), /SECRET|sk-test|"r"|syncToken/);
});

test('이전 데이터는 백업하고 명단을 옮긴다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cal-'));
  writeFileSync(join(dir, 'db.json'), JSON.stringify({ projects: [{ id: 'p', name: 'P' }], programs: [], schedules: [{ id: 's' }], participants: [{ id: 'x' }], settings: { apiKey: 'old' } }));
  const { db } = openStore(dir);
  assert.ok(existsSync(join(dir, 'db.v1.json')));
  assert.deepEqual([db.participants.length, db.schedules.length, db.settings.apiKey], [1, 0, undefined]);
});

test('전화번호, CSV, 인코딩', () => {
  assert.equal(normalizePhone('10-1234-5678'), '01012345678');
  assert.equal(normalizePhone('+82 10 1234 5678'), '01012345678');
  assert.deepEqual(parseCsv('a,"b,""c""\nd"\r\n1,2'), [['a', 'b,"c"\nd'], ['1', '2']]);
  assert.equal(decodeText(Buffer.from([0xc0, 0xcc, 0xb8, 0xa7])), '이름');
  assert.ok(toCsv([['=1+1']]).includes("'=1+1"));
});
test('미동의 번호 제외와 대상별 완료 및 취소',async()=>{
 const {app,store,scheduleId}=await setup();
 const key=scheduleId+':D3';
 const d=await app.run('draft',{scheduleId,stage:'D3'});
 assert.equal(d.rows.filter(r=>r.eligible).length,0);
 await assert.rejects(app.run('setDone',{key,group:'self',done:true}));
 store.db.participants[0].consent=true;
 await app.run('setDone',{key,group:'self',done:true});
 assert.ok(!store.db.done[key]);
 await app.run('setDone',{key,group:'guardian',done:true});
 assert.ok(store.db.done[key]);
 await app.run('setDone',{key,group:'guardian',done:false});
 assert.ok(!store.db.done[key]&&store.db.done[key+':self']);
});

test('Gemini 키 누락, 개인정보, 한도 초과 시 안전하게 중단',async()=>{
 let calls=0;
 const mock=async()=>{calls++;return {ok:false,status:429}};
 await assert.rejects(writeDraft({},'',mock),/미설정/);
 await assert.rejects(writeDraft({장소:'010-1234-1234',사업유형:'개인정보',이름:'가명'},'key',async(url,opts)=>{assert.deepEqual(JSON.parse(JSON.parse(opts.body).contents[0].parts[0].text),{안내구분:'일정 안내',사업유형:'기타'});return {ok:false,status:429}}),/한도/);
 await assert.rejects(writeDraft({},'key',mock),/한도/);
 assert.equal(calls,1);
 const {store}=await setup();
 assert.doesNotMatch(JSON.stringify(store.db),/SECRET|sk-test/);
});
import {makeForm,workbook} from '../public/export.js';
test('솔라피 양식은 동의한 수신자만 구분하고 같은 보호자 번호의 자녀 이름을 묶는다',()=>{
 const row={eligible:true,recipient:'guardian',phone:'01000000001',name:'가람'};
 const draft={solapi:{guardian:'#{이름} 학생 보호자님',self:'#{이름}님'},rows:[row,row,{...row,name:'나래'},{...row,eligible:false,name:'제외'},{...row,recipient:'self',phone:'01000000002'}]};
 assert.deepEqual(makeForm(draft,'guardian').rows,[['01000000001','가람·나래']]);
 assert.deepEqual(makeForm(draft,'self').rows,[['01000000002','가람']]);
 assert.ok(makeForm({...draft,stale:true},'self').error);
 assert.ok(makeForm({...draft,solapi:{self:'안녕하세요'}},'self').error);
 assert.ok(makeForm({...draft,rows:[{...row,name:'=1+1'}]},'guardian').error);
 const bytes=workbook([['수신번호','이름'],...makeForm(draft,'guardian').rows]);
 assert.match(Buffer.from(bytes).toString(),/01000000001/);
});
