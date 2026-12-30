// 화면에서 호출하는 기능
import { randomUUID } from 'node:crypto';
import * as L from './logic.js';
import * as F from './files.js';
import * as G from './google.js';
import { writeDraft } from './ai.js';

const TYPES = Object.keys(L.TYPE_NOTES);
const str = v => String(v ?? '').trim();
const fail = message => { throw Object.assign(new Error(message), { user: true }); };
const need = (value, label) => str(value) || fail(`${label}을(를) 입력해 주세요.`);

export function createActions(store, { env = {}, fetchImpl, ai = writeDraft, now = () => Date.now() } = {}) {
  const { db } = store;
  const googleClientId=str(env.GOOGLE_CLIENT_ID);
  const googleClientSecret=str(env.GOOGLE_CLIENT_SECRET);
  const geminiKey=str(env.GEMINI_API_KEY);
  const ready=!!(googleClientId&&googleClientSecret);
  const previous=db.settings.oauthClient || db.settings.googleClientId;
  if(previous && googleClientId && previous!==googleClientId) db.settings.googleRefreshToken='';
  if(googleClientId) db.settings.oauthClient=googleClientId;
  const credentials={googleClientId,googleClientSecret,get googleRefreshToken(){return db.settings.googleRefreshToken}};
  const today = () => L.kstNow(now());
  const find = (list, id, label) => db[list].find(x => x.id === id) || fail(`${label}을(를) 찾을 수 없습니다.`);
  const connected = () => ready && !!db.settings.googleRefreshToken;

  let google, pending, calendars = [], syncError = '';
  const api = () => (google ||= G.createGoogle(credentials, fetchImpl));

  function upsert(list, id, values) {
    let item = id && db[list].find(x => x.id === id);
    if (item) Object.assign(item, values);
    else db[list].push(item = { id: randomUUID(), ...values });
    return item;
  }

  function forget(scheduleIds) {
    for (const map of [db.done, db.drafts]) {
      for (const key of Object.keys(map)) if (scheduleIds.has(key.split(':')[0])) delete map[key];
    }
  }

  function dropSchedules(filter) {
    const gone = new Set(db.schedules.filter(filter).map(s => s.id));
    db.schedules = db.schedules.filter(s => !gone.has(s.id));
    forget(gone);
  }

  // 일정도 참여자도 없는 프로그램은 지운다 (제목을 바꾼 일정 등)
  function prunePrograms() {
    db.programs = db.programs.filter(g => db.schedules.some(s => s.programId === g.id) || db.members.some(m => m.programId === g.id));
  }

  const ensureProgram = (projectId, name) =>
    db.programs.find(p => p.projectId === projectId && p.name === name) || upsert('programs', null, { projectId, name });

  // ---- 구글 연결 ----
  function startAuth(redirectUri) {
    if (!ready) fail('.env에 구글 OAuth ID와 비밀값을 입력하고 재시작하세요.');
    pending = { ...G.createPkce(), redirectUri };
    return G.authUrl({ clientId: googleClientId, ...pending });
  }

  async function finishAuth({ code, state, error }) {
    if (error) fail(`구글 연결이 취소되었습니다 (${error}).`);
    if (!pending || !code || state !== pending.state) fail('연결 요청이 맞지 않습니다. 설정에서 다시 연결해 주세요.');
    const { verifier, redirectUri } = pending;
    pending = null;
    db.settings.googleRefreshToken = await api().exchange({ code, verifier, redirectUri });
    // 다른 계정일 수 있으므로 처음부터 다시 읽는다
    for (const p of db.projects) p.syncToken = '';
    await loadCalendars();
    await sync();
  }

  async function loadCalendars() {
    if (!connected()) fail('먼저 구글을 연결해 주세요.');
    calendars = await api().calendars();
  }

  function disconnect() {
    db.settings.googleRefreshToken = '';
    for (const p of db.projects) p.syncToken = '';
    google = null;
    calendars = [];
    syncError = '';
  }

  // ---- 동기화 ----
  async function syncProject(project) {
    let result, full = !project.syncToken;
    try {
      result = await api().events(project.calendarId, project.syncToken);
    } catch (e) {
      if (e.status !== 410) throw e;
      full = true;
      result = await api().events(project.calendarId);
    }
    const prefix = project.id + '~';
    const seen = new Set();
    const oldest = L.addDays(today().date, -60); // 오래전에 끝난 일정은 보관하지 않는다
    for (const event of result.items) {
      const id = prefix + event.id;
      const parsed = event.status === 'cancelled' ? null : G.parseEvent(event);
      if (!parsed || (parsed.endDate || parsed.date) < oldest) {
        dropSchedules(s => s.id === id);
        continue;
      }
      seen.add(id);
      const { title, ...values } = parsed;
      const old = db.schedules.find(s => s.id === id);
      const moved = old && old.date !== values.date;
      // 날짜가 바뀌면 완료 표시만 지운다. 초안은 남겨 두고 draft()가 바뀐 것을 알아챈다
      const changes = old ? ['date','endDate','startTime','endTime','place','supplies'].filter(k=>(old[k]||'')!==(values[k]||'')) : [];
      if (changes.length && Object.keys(db.done).some(k=>k.startsWith(id+':'))) {
        old.review = changes.map(k=>({field:k,before:old[k],after:values[k]}));
      }
      if (changes.length) for (const key of Object.keys(db.done)) if (key.startsWith(id + ':')) delete db.done[key];
      const item = { id, projectId: project.id, programId: ensureProgram(project.id, title).id, ...values,
        addedDate: old && !moved ? old.addedDate : today().date };
      if (old) Object.assign(old, item);
      else db.schedules.push(item);
    }
    if (full) dropSchedules(s => s.projectId === project.id && !seen.has(s.id));
    Object.assign(project, { syncToken: result.syncToken || '', syncedAt: new Date(now()).toISOString(), syncError: '' });
  }

  async function sync() {
    if (!connected()) fail('먼저 구글을 연결해 주세요.');
    syncError = '';
    for (const project of db.projects.filter(p => p.calendarId && !p.archived)) {
      try {
        await syncProject(project);
      } catch (e) {
        if (!e.user) throw e;
        project.syncError = e.message;
        syncError = e.code === 'invalid_grant' ? '구글 연결이 만료되었습니다. 설정에서 다시 연결해 주세요.' : e.message;
      }
    }
    prunePrograms();
  }

  // ---- 사업·참여자 ----
  async function saveProject(p) {
    const old = p.id && find('projects', p.id, '사업');
    const surveyUrl = str(p.surveyUrl);
    if (surveyUrl && !/^https?:\/\/\S+$/.test(surveyUrl)) fail('설문 링크는 http:// 또는 https:// 로 시작해야 합니다.');
    const calendarId = str(p.calendarId);
    if (calendarId && db.projects.some(x => x.id !== p.id && x.calendarId === calendarId)) fail('다른 사업에 이미 지정한 캘린더입니다.');
    const values = { name: need(p.name, '사업명'), type: TYPES.includes(p.type) ? p.type : '기타', archived: !!p.archived, calendarId, surveyUrl };
    if (old && old.calendarId !== calendarId) {
      dropSchedules(s => s.projectId === old.id);
      values.syncToken = values.syncedAt = values.syncError = '';
    }
    const saved = upsert('projects', p.id, values);
    prunePrograms();
    if (calendarId && !saved.archived && connected()) await sync();
    return { id: saved.id };
  }

  function deleteProject({ id }) {
    const programs = new Set(db.programs.filter(p => p.projectId === id).map(p => p.id));
    dropSchedules(s => s.projectId === id);
    db.programs = db.programs.filter(p => p.projectId !== id);
    db.members = db.members.filter(m => !programs.has(m.programId));
    db.projects = db.projects.filter(p => p.id !== id);
  }

  function participantValues(p) {
    const name = need(p.name, '이름');
    const phone = L.normalizePhone(p.phone), guardianPhone = L.normalizePhone(p.guardianPhone);
    const isMinor = !!p.isMinor;
    if (phone && !L.isMobile(phone)) fail(`${name}: 휴대폰 번호를 확인해 주세요.`);
    if (guardianPhone && !L.isMobile(guardianPhone)) fail(`${name}: 보호자 번호를 확인해 주세요.`);
    if (isMinor && !guardianPhone) fail(`${name}: 미성년자는 보호자 휴대폰 번호가 필요합니다.`);
    if (!isMinor && !phone) fail(`${name}: 휴대폰 번호가 필요합니다.`);
    return {
      name, phone, isMinor, guardianName: str(p.guardianName), guardianPhone,
      organization: str(p.organization), consent: !!p.consent, memo: str(p.memo),
    };
  }

  const saveParticipant = p => {
    if (p.id) find('participants', p.id, '참여자');
    return { id: upsert('participants', p.id, participantValues(p)).id };
  };

  function deleteParticipant({ id }) {
    db.participants = db.participants.filter(p => p.id !== id);
    db.members = db.members.filter(m => m.participantId !== id);
    prunePrograms();
  }

  function setMember({ programId, participantId, role, remove }) {
    find('programs', programId, '프로그램');
    find('participants', participantId, '참여자');
    const i = db.members.findIndex(m => m.programId === programId && m.participantId === participantId);
    if (remove) { if (i >= 0) db.members.splice(i, 1); prunePrograms(); }
    else if (i >= 0) db.members[i].role = str(role) || db.members[i].role;
    else db.members.push({ programId, participantId, role: str(role) || '참가자' });
  }

  // 일정 제목이 바뀌었을 때 참여자를 새 프로그램으로 옮긴다
  function moveMembers({ from, to }) {
    const source = find('programs', from, '프로그램'), target = find('programs', to, '프로그램');
    if (source.projectId !== target.projectId) fail('같은 사업의 프로그램으로만 옮길 수 있습니다.');
    if (from === to) return;
    for (const m of db.members.filter(m => m.programId === from)) setMember({ programId: to, participantId: m.participantId, role: m.role });
    db.members = db.members.filter(m => m.programId !== from);
    prunePrograms();
  }

  // ---- 명단 가져오기 ----
  const yes = v => /^(y|yes|예|o|1|true|동의)$/i.test(str(v));

  function importRow(row) {
    if (!/^(y|n|yes|no|예|아니오|o|x)$/i.test(str(row.미성년여부))) fail('미성년여부에 Y 또는 N을 입력해 주세요.');
    const values = participantValues({
      name: row.이름, phone: row.휴대폰, isMinor: yes(row.미성년여부), guardianName: row.보호자이름,
      guardianPhone: row.보호자휴대폰, organization: row.소속, consent: yes(row.동의여부), memo: row.메모,
    });
    if (row.프로그램명 && !row.사업명) fail('프로그램명이 있으면 사업명도 필요합니다.');
    const key = x => x.name + '|' + (x.phone || x.guardianPhone);
    const found = db.participants.find(x => key(x) === key(values));
    const person = upsert('participants', found?.id, values);
    if (row.사업명) {
      const project = db.projects.find(p => p.name === row.사업명) ||
        upsert('projects', null, { name: row.사업명, type: '기타', archived: false, calendarId: '', surveyUrl: '' });
      if (row.프로그램명) setMember({ programId: ensureProgram(project.id, row.프로그램명).id, participantId: person.id, role: row.역할 });
    }
    return found ? 'updated' : 'added';
  }

  // commit 이 아니면 결과만 보여주고 되돌린다
  function importCsv({ data, commit }) {
    const { headers, items } = F.csvObjects(F.decodeText(Buffer.from(data, 'base64')));
    const missing = ['이름', '미성년여부'].filter(h => !headers.includes(h));
    if (missing.length) fail(`항목이 없습니다: ${missing.join(', ')}. 양식을 내려받아 사용해 주세요.`);
    const snapshot = JSON.stringify(db);
    const restore = json => Object.assign(db, JSON.parse(json));
    const result = { added: 0, updated: 0, errors: [], rows: [], headers };
    items.forEach((row, i) => {
      const before = JSON.stringify(db);
      try {
        result[importRow(row)]++;
        const shown = { ...row };
        for (const k of ['휴대폰', '보호자휴대폰']) if (shown[k]) shown[k] = L.normalizePhone(shown[k]);
        result.rows.push(shown);
      } catch (e) {
        if (!e.user) throw e;
        restore(before);
        result.errors.push(`${i + 2}번째 줄: ${e.message}`);
      }
    });
    if (!commit) restore(snapshot);
    return result;
  }

  // ---- 문구 추천과 대상자 ----
  function context(scheduleId, stage) {
    if (!Object.hasOwn(L.STAGES, stage)) fail('안내 구분이 올바르지 않습니다.');
    const schedule = find('schedules', scheduleId, '일정');
    const program = find('programs', schedule.programId, '프로그램');
    const project = find('projects', program.projectId, '사업');
    if (stage === 'SURVEY' && !project.surveyUrl) fail('사업에 설문 링크를 먼저 입력해 주세요.');
    const date = today().date;
    if (stage !== 'SURVEY' && schedule.date < date) fail('이미 지난 일정입니다.');
    const info = {
      안내구분: stage === 'SURVEY' ? '만족도 조사' : '일정 안내',
      사업명: project.name, 사업유형: project.type, 일정제목: program.name,
      ...(stage === 'SURVEY' ? {} : {
        시점: L.relativeDay(date, schedule.date), 일시: L.formatWhen(schedule), 장소: schedule.place, 준비물: schedule.supplies,
      }),
    };
    return { schedule, program, project, stage, today: date, info, basis: JSON.stringify([2,info,project.surveyUrl]) };
  }

  function recipients({ program, project }, texts) {
    const rows = [], warnings = [];
    for (const m of db.members.filter(m => m.programId === program.id)) {
      const person = db.participants.find(p => p.id === m.participantId);
      const { list, error } = L.recipientsFor(person);
      if (error) warnings.push(error);
      if (!person.consent) warnings.push(`${person.name}: 개인정보 동의가 없습니다.`);
      for (const r of list) {
        rows.push({ eligible: !!person.consent, ...r, participantId: person.id, name: person.name, role: m.role,
          text: L.personalize(texts[r.recipient], { name: person.name, surveyUrl: project.surveyUrl }) });
      }
    }
    return { rows, warnings };
  }

  // 저장한 초안이 있으면 쓰고, 없거나 일정이 바뀌었으면 새로 만든다
  async function draft({ scheduleId, stage, regenerate }) {
    const ctx = context(scheduleId, stage);
    const key = `${scheduleId}:${stage}`;
    let saved = db.drafts[key], notice = '';
    const stale = !!saved && saved.basis !== ctx.basis;
    // 직접 고친 문구는 다시 만들기를 눌러야 덮어쓴다
    if (!saved || regenerate || (stale && saved.source !== 'edited')) {
      try {
        const intro = await ai({안내구분:ctx.info.안내구분,사업유형:TYPES.includes(ctx.project.type)?ctx.project.type:'기타'}, geminiKey);
        const texts = L.assembleDraft(ctx,intro);
        saved = db.drafts[key] = { ...texts, source: 'ai', basis: ctx.basis };
      } catch (e) {
        delete db.drafts[key];
        saved = { ...L.templateDraft(ctx), source: 'template', basis: ctx.basis };
        notice = `AI 문구를 만들지 못해 기본 문구를 보여줍니다: ${e.message}`;
      }
    }
    const texts = { self: saved.self, guardian: saved.guardian };
    return {
      basis: ctx.basis, texts, source: saved.source, stale: saved.basis !== ctx.basis, notice,
      solapi: Object.fromEntries(Object.entries(texts).map(([k,t])=>[k,L.personalize(t.replaceAll('#{이름}','{이름}'),{name:'#{이름}',surveyUrl:ctx.project.surveyUrl})])),
      generic: { self: L.genericText(texts.self, ctx.project.surveyUrl), guardian: L.genericText(texts.guardian, ctx.project.surveyUrl) },
      ...recipients(ctx, texts),
    };
  }

  function saveDraft({ scheduleId, stage, self, guardian }) {
    const ctx = context(scheduleId, stage);
    self=str(self).replaceAll('#{이름}','{이름}');
    guardian=str(guardian).replaceAll('#{이름}','{이름}');
    db.drafts[`${scheduleId}:${stage}`] = {
      self: need(self, '참여자 문구'), guardian: need(guardian, '보호자 문구'), source: 'edited', basis: ctx.basis,
    };
  }

  // ---- 설정 ----
  function acknowledge({id}) {
    delete find('schedules',id,'일정').review;
  }
  function setDone({ key, done, group }) {
    const i=key.lastIndexOf(':');
    const ctx=context(key.slice(0,i),key.slice(i+1));
    if (group) {
      const {rows,warnings}=recipients(ctx,{self:'',guardian:''});
      const groups=[...new Set(rows.filter(r=>r.eligible).map(r=>r.recipient))];
      if (!groups.includes(group) || (done && warnings.length)) fail('대상자 정보를 먼저 확인해 주세요.');
      if (db.done[key]) for(const g of groups) db.done[key+':'+g]=true;
      if(done) db.done[key+':'+group]=true;
      else delete db.done[key+':'+group];
      done=groups.every(g=>db.done[key+':'+g]);
    } else if (!done) {
      for(const g of ['self','guardian']) delete db.done[key+':'+g];
    }
    if (done) db.done[key] = true; else delete db.done[key];
  }

  function state() {
    const { settings, drafts, projects, ...rest } = db;
    return {
      ...rest,
      projects: projects.map(({ syncToken, ...p }) => p),
      settings: {
        calendarReady: ready, geminiReady: !!geminiKey,
      },
      connected: connected(), calendars, syncError,
      tasks: L.computeTasks(db, today()),
      now: today(),
    };
  }

  const actions = {
    saveProject, deleteProject, saveParticipant, deleteParticipant, setMember, moveMembers, importCsv,
    draft, saveDraft, acknowledge, setDone, disconnect, sync, loadCalendars,
  };
  // 동시에 실행되면 데이터가 섞일 수 있어 하나씩 처리한다
  let queue = Promise.resolve();
  const serial = fn => {
    const next = queue.then(async () => {
      try { return (await fn()) || {}; }
      finally { store.save(); }
    });
    queue = next.catch(() => {});
    return next;
  };
  return {
    state,
    connected,
    startAuth,
    finishAuth: query => serial(() => finishAuth(query)),
    run: (name, args) => serial(() => {
      if (!Object.hasOwn(actions, name)) fail('알 수 없는 요청입니다.');
      return actions[name](args || {});
    }),
  };
}
