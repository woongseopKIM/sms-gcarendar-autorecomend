import { makeForm, workbook } from './export.js';
const TABS = [['home','오늘의 업무'],['calendar','전체 일정'],['projects','사업 관리'],['people','참여자 관리'],['settings','환경설정']];
let filter='open', issueOnly=false, monthOffset=0, dirty=false;
const labels={self:'참여자',guardian:'보호자'};
const invalid=p=>!p.consent||(!p.isMinor&&!p.phone)||(p.isMinor&&!p.guardianPhone);
const changeLabels={date:'시작일',endDate:'종료일',place:'장소',supplies:'준비물',startTime:'시작',endTime:'종료'};
const review=s=>s.review?.map(c=>esc(changeLabels[c.field])+' '+esc(c.before||'미정')+' → '+esc(c.after||'미정')).join(' · ')||'';
const STAGE = { D7: 'D-7', D5: 'D-5', D3: 'D-3', D1: 'D-1', D0: '당일', SURVEY: '만족도 조사' };
const SOURCE = { ai: 'AI 추천', template: '기본 문구', edited: '직접 고침' };

let S, tab = 'home', edit = null, projectId = null, compose = null, draft = null, draftError = '', draftSeq = 0;
let who = 'self', editorOpen = false, upload = null, search = '';

const $ = sel => document.querySelector(sel);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const by = (list, id) => S[list].find(x => x.id === id);
const program = id => by('programs', id) || {};
const project = id => by('projects', id) || {};
const programLabel = p => `${project(p.projectId).name} / ${p.name}`;
const phone = p => String(p || '').replace(/^(\d{2,3})(\d{3,4})(\d{4})$/, '$1-$2-$3');
const clock = iso => (iso ? new Date(iso).toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }).slice(5, 16) : '-');

function toast(message, error) {
  const t = $('#toast');
  t.textContent = message;
  t.className = error ? 'error' : '';
  t.style.display = 'block';
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.style.display = 'none'), error ? 8000 : 4000);
}

async function api(name, args) {
  const res = await fetch('/api/' + name, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args || {}) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}
async function reload() {
  S = await (await fetch('/api/state')).json();
  render();
}
async function act(name, args, message) {
  try {
    const result = await api(name, args);
    await reload();
    if (message) toast(message);
    return result;
  } catch (e) {
    await reload();
    toast(e.message, true);
    return null;
  }
}

const options = (list, value, label = x => x, val = x => x) =>
  list.map(x => `<option value="${esc(val(x))}"${val(x) === value ? ' selected' : ''}>${esc(label(x))}</option>`).join('');
const input = (label, name, value, type = 'text', extra = '') =>
  `<label>${label}<input name="${name}" type="${type}" value="${esc(value)}" ${extra}></label>`;
const select = (label, name, html) => `<label>${label}<select name="${name}">${html}</select></label>`;
const check = (label, name, on) => `<label class="check"><input type="checkbox" name="${name}"${on ? ' checked' : ''}>${label}</label>`;
const button = (label, action, id = '', cls = '') => `<button type="button" class="${cls}" data-do="${action}" data-id="${esc(id)}">${label}</button>`;
const table = (heads, rows, empty) => rows.length
  ? `<div class="scroll"><table><tr>${heads.map(h => `<th>${h}</th>`).join('')}</tr>${rows.join('')}</table></div>`
  : `<p class="sub">${empty}</p>`;
const tr = cells => `<tr>${cells.map(c => `<td>${c}</td>`).join('')}</tr>`;
const formButtons = id => `<div class="row"><button class="primary">${id ? '저장' : '등록'}</button>${button('닫기', 'cancelEdit')}</div>`;
const drawer = (title, form) => `<div class="overlay"><section class="drawer"><h2>${title}</h2>${form}</section></div>`;
const heading = (title, actions = '') => `<div class="heading"><h2 class="title">${title}</h2><div class="row">${actions}</div></div>`;
const dday = date => Math.round((Date.parse(date) - Date.parse(S.now.date)) / 864e5);
const ddayText = n => (n === 0 ? 'D-day' : n > 0 ? `D-${n}` : '종료');
const sortKey = x => x.date + (x.startTime || '');
const schedulesOf = id => S.schedules.filter(x => x.projectId === id).sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
const nextOf = id => schedulesOf(id).find(x => (x.endDate || x.date) >= S.now.date);
const membersOf = programId => S.members.filter(m => m.programId === programId);
const rail = s => `<ol class="rail">${[7, 5, 3, 1, 0].map(n => {
  const left = dday(s.date);
  return `<li class="${S.done[`${s.id}:D${n}`] ? 'done' : left === n ? 'now' : left < n ? 'past' : ''}">${n ? 'D-' + n : '당일'}</li>`;
}).join('')}</ol>`;

// ---- 화면 ----
function agenda(list){
  return list.map(s=>button('<strong>'+esc(s.date.slice(5))+(s.endDate&&s.endDate!==s.date?' ~ '+esc(s.endDate.slice(5)):'')+'</strong><span>'+esc(s.startTime||'종일')+'</span><div>'+esc(program(s.programId).name)+'<div class="sub">'+esc(project(s.projectId).name)+' · '+esc(s.place||'장소 미정')+'</div></div>›','openSchedule',s.id,'agenda')).join('')||'<div class="empty">등록된 일정이 없습니다.</div>';
}
const VIEWS = {
  home() {
    const open=S.tasks.filter(t=>!t.done);
    const groups={open,late:open.filter(t=>!t.today),today:open.filter(t=>t.today),done:S.tasks.filter(t=>t.done)};
    const stats=['남은 업무','지난 업무','오늘 할 일','처리 완료'].map((name,i)=>{
      const k=Object.keys(groups)[i];
      return button(name+'<strong>'+groups[k].length+'<small> 건</small></strong>','filter',k,'metric '+k+(filter===k?' active':''));
    }).join('');
    const tasks=groups[filter].map(t=>{
      const s=by('schedules',t.scheduleId), ms=membersOf(s.programId);
      const warn=ms.filter(m=>invalid(by('participants',m.participantId))).length;
      const partial=Object.keys(labels).find(g=>S.done[t.key+':'+g]);
      const status=t.done?'완료':!ms.length?'명단 없음':warn?'정보 확인 '+warn+'명':partial?labels[partial]+' 완료':ms.length+'명 등록';
      return '<div class="job"><span class="chip '+(!t.today&&!t.done?'urgent':'')+'">'+esc(t.label)+'</span><div><b>'+esc(t.programName)+'</b><div class="sub">'+esc(t.projectName)+' · '+esc(t.date.slice(5))+' '+esc(t.startTime||'종일')+'</div></div><div class="sub">'+(t.done?'처리 완료':t.today?'오늘':'기한 '+t.due.slice(5))+'<br>'+status+'</div>'+button(t.done?'다시 보기':/D[75]/.test(t.stage)?'준비 확인':'문자 준비','task',t.key,t.done?'':'primary')+'</div>';
    }).join('');
    const active=S.projects.filter(p=>!p.archived);
    const last=active.map(p=>p.syncedAt).filter(Boolean).sort().pop();
    const issues=active.filter(p=>p.syncError||!p.calendarId).map(p=>'<div class="alert">'+esc(p.name)+' · '+(p.syncError?'동기화 실패':'캘린더 미지정')+button('사업 설정','editProject',p.id)+'</div>').join('');
    const changes=S.schedules.filter(s=>s.review&&!project(s.projectId).archived).map(s=>'<div class="alert">'+esc(program(s.programId).name)+' · '+review(s)+button('변경 확인','openSchedule',s.id)+'</div>').join('');
    const setup=!S.connected||!active.length||!S.members.length;
    const next=S.schedules.filter(s=>!project(s.projectId).archived&&dday(s.date)>=0&&dday(s.date)<7).sort((a,b)=>sortKey(a).localeCompare(sortKey(b)));
    return '<div class="eyebrow">'+S.now.date.replaceAll('-','. ')+' · '+('일월화수목금토'[new Date(S.now.date).getUTCDay()])+'요일</div>'+
      heading('오늘의 업무',(S.connected?'<span class="sub">최근 동기화 '+clock(last)+'</span>'+button('새로고침','sync'):button('구글 연결','goSettings'))+('Notification' in window&&Notification.permission==='default'?button('PC 알림 켜기','notify'):''))+
      (setup?'<section class="welcome"><div><h3>일정 안내를 시작하세요</h3>① 구글 연결　 ② 사업과 캘린더 연결　 ③ 참여자 등록</div>'+(!S.connected?button('연결 설정 →','goSettings'):!active.length?button('사업 추가 →','newProject'):button('명단 등록 →','importList'))+'</section>':'')+
      (S.syncError?'<p class="alert">'+esc(S.syncError)+'</p>':'')+issues+changes+
      '<div class="metrics">'+stats+'</div><section class="panel"><div class="row between"><h3>안내 업무</h3><span class="sub">일정 시작일 기준 · 직접 발송</span></div>'+(tasks||'<div class="empty">'+(setup?'설정을 마치면 일정별 안내 업무가 여기에 표시됩니다.':'해당하는 업무가 없습니다.')+'</div>')+'</section>'+
      '<section class="panel"><div class="row between"><h3>앞으로 7일</h3>'+button('전체 일정 →','calendar')+'</div>'+agenda(next)+'</section>';
  },
  calendar(){
    const d=new Date(S.now.date.slice(0,7)+'-01');
    d.setUTCMonth(d.getUTCMonth()+monthOffset);
    const month=d.toISOString().slice(0,7);
    return heading(month.replace('-','년 ')+'월',button('이전 달','month','-1')+button('이번 달','month','0')+button('다음 달','month','1'))+'<section class="panel">'+agenda(S.schedules.filter(s=>!project(s.projectId).archived&&s.date.slice(0,7)<=month&&(s.endDate||s.date).slice(0,7)>=month).sort((a,b)=>sortKey(a).localeCompare(sortKey(b))))+'</section>';
  },
  projects() {
    const open=S.tasks.filter(t=>!t.done);
    const cards = S.projects.filter(x => !x.archived).map(x => {
      const next = nextOf(x.id);
      const count = open.filter(t => t.projectId === x.id).length;
      return `<button type="button" class="tile" data-do="openProject" data-id="${esc(x.id)}">
        <span class="row between"><span class="chip">${esc(x.type)}</span>${count ? `<span class="chip strong">할 일 ${count}</span>` : ''}</span>
        <span class="tile-name">${esc(x.name)}</span>
        ${next ? `<span class="row between"><span>${esc(program(next.programId).name)}<span class="sub block">${next.date.slice(5)} ${next.startTime}</span></span><span class="big">${ddayText(dday(next.date))}</span></span>${rail(next)}`
          : `<span class="sub">${x.calendarId ? '예정된 일정이 없습니다' : '캘린더를 지정해 주세요'}</span>`}
        ${x.syncError ? '<span class="bad">동기화 실패</span>' : `<span class="sub">동기화 ${clock(x.syncedAt)}</span>`}</button>`;
    }).join('');
    const notify = 'Notification' in window && Notification.permission === 'default' ? button('PC 알림 켜기', 'notify') : '';
    const sync = S.connected ? button('지금 동기화', 'sync') : button('구글 연결하기', 'goSettings', '', 'primary');
    return `${heading('내 사업', `<span class="chip">${S.now.date}</span>${sync}${notify}`)}
      ${S.syncError ? `<section class="panel bad">${esc(S.syncError)}</section>` : ''}
      <div class="tiles">${cards}<button type="button" class="tile add" data-do="newProject">+ 사업 추가</button></div>
      ${S.projects.filter(x=>x.archived).map(x=>button(esc(x.name)+' · 보관됨','editProject',x.id)).join('')}`;
  },

  project() {
    const x = by('projects', projectId);
    if (!x) return VIEWS.home();
    const list = schedulesOf(x.id), upcoming = list.filter(s => (s.endDate || s.date) >= S.now.date), past = list.filter(s => !upcoming.includes(s)).reverse();
    const item = s => `<button type="button" class="session ${compose?.scheduleId === s.id ? 'on' : ''}" data-do="openSchedule" data-id="${esc(s.id)}">
        <span class="row between"><b>${esc(program(s.programId).name)}</b><span class="chip">${ddayText(dday(s.date))}</span></span>
        <span class="sub">${s.date} ${s.startTime}${s.place ? ' · ' + esc(s.place) : ''}</span>
        <span class="sub">${membersOf(s.programId).length ? `참여자 ${membersOf(s.programId).length}명` : '대상자 없음'}</span></button>`;
    // 일정이 없어진 프로그램(제목 변경 등)에 남은 참여자를 옮길 수 있게 한다
    const own = S.programs.filter(g => g.projectId === x.id);
    const orphans = own.filter(g => !list.some(s => s.programId === g.id));
    const targets = own.filter(g => !orphans.includes(g));
    const orphanList = orphans.map(g => `<form class="row" data-form="moveMembers"><input type="hidden" name="from" value="${esc(g.id)}">
        <span class="grow">${esc(g.name)} (${membersOf(g.id).length}명)</span>
        ${targets.length ? `<select name="to">${options(targets, '', p => p.name, p => p.id)}</select><button>옮기기</button>` : ''}</form>`).join('');
    return `${button('← 오늘의 업무', 'goHome', '', 'link')}${heading(esc(x.name), button('사업 수정', 'editProject', x.id))}
      ${x.syncError ? `<section class="panel bad">${esc(x.syncError)}</section>` : ''}
      ${orphanList ? `<section class="panel"><h3>일정이 없는 프로그램</h3><div class="sub">구글 캘린더에서 제목을 바꿨다면 새 일정 쪽으로 옮겨 주세요.</div>${orphanList}</section>` : ''}
      ${list.length ? `<div class="split"><aside>${upcoming.map(item).join('') || '<div class="panel sub">예정된 일정이 없습니다</div>'}
        ${past.length ? `<h3>지난 일정</h3>${past.map(item).join('')}` : ''}</aside><div>${composer()}</div></div>`
        : `<section class="panel sub">${x.calendarId ? '지정한 캘린더에 일정을 추가해 주세요' : '"사업 수정"에서 구글 캘린더를 지정해 주세요'}</section>`}`;
  },

  people() {
    const memberOf = id => S.members.filter(m => m.participantId === id)
      .map(m => `${esc(programLabel(program(m.programId)))}(${esc(m.role)}) ${button('×', 'removeMember', m.programId + '|' + id)}`).join(', ');
    const list = S.participants.filter(x=>!issueOnly||invalid(x)).filter(x => !search || (x.name + x.phone + x.guardianPhone + x.organization).includes(search));
    return `${heading('참여자 관리', button(issueOnly?'전체 보기':'확인 필요만 보기','issues')+button('명단 가져오기','importList')+button('참여자 추가', 'newParticipant', '', 'primary'))}
      <form class="row" data-form="search"><input name="q" value="${esc(search)}" placeholder="이름, 번호, 소속"><button>검색</button></form>
      ${table(['이름', '휴대폰', '보호자', '동의', '프로그램(역할)', ''], list.map(x => tr([
        esc(x.name) + (x.isMinor ? ' <span class="tag">미성년</span>' : ''), phone(x.phone), x.isMinor ? `${esc(x.guardianName)} ${phone(x.guardianPhone)}` : '-',
        x.consent ? '받음' : '<span class="bad">없음</span>', memberOf(x.id),
        `${button('수정', 'editParticipant', x.id)} ${button('삭제', 'deleteParticipant', x.id, 'danger')}`])), '참여자가 없습니다.')}`;
  },

  import() {
    let result = '';
    if (upload?.result) {
      const r = upload.result;
      result = `<div class="card"><b>미리보기: 새로 ${r.added}건, 갱신 ${r.updated}건, 오류 ${r.errors.length}건</b>
        ${r.errors.length ? `<pre class="bad">${esc(r.errors.join('\n'))}</pre>` : ''}
        ${table(r.headers.map(esc), r.rows.slice(0, 20).map(row => tr(r.headers.map(h => esc(row[h])))), '저장할 수 있는 줄이 없습니다.')}
        <div class="row">${r.added + r.updated ? button(`오류 없는 ${r.added + r.updated}건 저장`, 'commitCsv', '', 'primary') : ''}${button('취소', 'cancelCsv')}</div></div>`;
    }
    return `<h2>참여자 명단 CSV</h2><div class="card"><div class="row"><a class="button" href="/template/roster.csv" download>빈 양식 내려받기</a>
      <label class="check">작성한 CSV 올리기 <input type="file" accept=".csv" data-upload></label></div>
      <div class="sub">프로그램명은 구글 캘린더의 일정 제목과 똑같이 적어 주세요.</div></div>${result}`;
  },

  settings() {
    const s = S.settings;
    return `<h2 class="title">환경설정</h2>
    <p>configure.bat으로 .env를 수정한 뒤 서버 창을 닫고 start.bat을 다시 실행하세요.</p>
    <section class="panel"><h3>1. Google Calendar · 읽기 전용</h3>
    <p>${S.connected?'연결됨 · 사업 관리에서 캘린더를 지정하세요.':s.calendarReady?'인증 정보 입력됨 · 계정 승인이 필요합니다.':'데스크톱 앱 OAuth 인증 정보를 .env에 입력하세요.'}</p>
    <div class="row"><a class="button" target="_blank" rel="noopener" href="https://console.cloud.google.com/apis/library/calendar-json.googleapis.com">Calendar API 설정 ↗</a>
    ${s.calendarReady?'<a class="button" href="/auth/google">'+(S.connected?'다시 연결':'구글 연결')+'</a>':''}
    ${S.connected?button('연결 해제','disconnect','','danger'):''}</div></section>
    <section class="panel"><h3>2. Gemini 3.1 Flash-Lite</h3>
    <p>${s.geminiReady?'키 입력됨 · 문자 준비 시 Gemini에 요청합니다.':'키 없음 · 기본 문구를 사용합니다.'}</p>
    <p>무료 등급 프로젝트의 키를 사용하세요. Gemini에는 안내 구분과 사업 유형만 전달합니다. 명단과 일정 상세는 PC에서 결합합니다.</p>
    <a class="button" href="https://aistudio.google.com/api-keys" target="_blank" rel="noopener">Google AI Studio 열기 ↗</a></section>`;
  },
};

// 선택한 일정의 추천 문구와 발송 대상자
function composer() {
  const s = compose && by('schedules', compose.scheduleId);
  if (!s) return '<section class="panel sub">왼쪽에서 일정을 선택해 주세요</section>';
  const past = dday(s.date) < 0;
  const stages = [...(past ? [] : ['D7', 'D5', 'D3', 'D1', 'D0']), ...(project(s.projectId).surveyUrl ? ['SURVEY'] : [])];
  const key = `${s.id}:${compose.stage}`;
  const top = (s.review?'<div class="alert">'+review(s)+button('확인했어요','acknowledge',s.id)+'</div>':'')+`<section class="panel"><div class="row between"><div><h3>${esc(program(s.programId).name)}</h3><div class="sub">${s.date}${s.endDate ? ' ~ ' + s.endDate : ''} ${s.startTime}${s.place ? ' · ' + esc(s.place) : ''}${s.supplies ? ' · 준비물 ' + esc(s.supplies) : ''}</div></div>
      <div class="row">${button('참여자 추가', 'newParticipant')}</div></div>${past ? '' : rail(s)}
      <div class="seg">${stages.map(k => button(STAGE[k], 'stage', k, compose.stage === k ? 'on' : '')).join('')}</div></section>`;
  if (!compose.stage) return top + '<section class="panel sub">지난 일정입니다</section>';
  if (!draft) return top + `<section class="panel sub">${esc(draftError || '추천 문구를 만드는 중입니다')}</section>`;

  const rows=draft.rows.filter(r=>r.recipient===who&&r.eligible);
  const form=makeForm(draft,who);
  const nums=numbers(who);
  const complete=k=>S.done[key]||S.done[key+':'+k];
  const prep=['D5','D7'].includes(compose.stage);
  const tabs=Object.keys(labels).map(k=>button(labels[k]+' '+numbers(k).length+'건'+(complete(k)?' ✓':''),'who',k,who===k?'on':'')).join('');
  const group=prep?'':who;
  const finished=prep?S.done[key]:complete(who);
  const finish=finished?button('완료 취소','finish',group):prep||(!draft.stale&&nums.length&&!draft.warnings.length)?button(prep?'준비 완료':labels[who]+' 안내 완료','finish',group,'primary'):'';
  return top+`<section class="panel"><div class="row between"><h3>안내 문자</h3><span class="chip">${SOURCE[draft.source]}</span></div>
    <div class="seg">${tabs}</div>
    ${draft.notice?'<p class="bad">'+esc(draft.notice)+'</p>':''}
    ${draft.stale?'<p class="bad">일정이 달라졌습니다. 문구를 수정해 저장하거나 다시 만들어 주세요.</p>':''}
    <div class="bubble">${esc(draft.generic[who])}</div>
    <div class="row between"><span class="sub">${[...draft.generic[who]].length}자 · 공통 문구</span>${button('다시 만들기','regenerate')}</div>
      <details id="editor"${editorOpen || draft.stale ? ' open' : ''}><summary>문구 수정</summary>
        <form data-form="saveDraft"><label>참여자<textarea name="self">${esc(draft.texts.self)}</textarea></label>
        <label>보호자<textarea name="guardian">${esc(draft.texts.guardian)}</textarea></label>
        <div class="sub">{이름}, {설문링크} 자리는 자동으로 채워집니다.</div><div class="row"><button class="primary">저장</button></div></form></details></section>
    <section class="panel transfer">
      <div class="row between"><h3>솔라피 맞춤 발송</h3><span class="chip">${labels[who]} · ${form.rows.length}건</span></div>
      <p class="sub">메시지 보내기에서 아래 문구를 붙여넣고 엑셀 탭에 명단을 올리세요. ${who==='guardian'?'보호자 번호에 학생 이름을 연결합니다.':'참여자 이름을 연결합니다.'}</p>
      <div class="bubble">${esc(form.text)}</div>
      ${form.error?'<p class="bad">'+esc(form.error)+'</p>':`<div class="row">${button('1. 치환 문구 복사','solapiText','','primary')}${button('2. 명단 엑셀 받기','solapiFile')}${button('표 복사','solapiTable')}</div>
      <details><summary>이름 적용 미리보기 · ${form.rows.length}건</summary>
      <div class="people">${form.rows.map(([num,name])=>'<div><b>'+esc(phone(num))+'</b><pre>'+esc(form.text.replaceAll('#{이름}',()=>name))+'</pre></div>').join('')}</div></details>`}
      <p class="sub">수신번호와 이름 열을 확인한 후 직접 발송하세요. 표 복사는 엑셀 A1에 붙여넣는 용도입니다.</p>
    </section>
    <section class="panel"><h3>${labels[who]} 연락처 · ${nums.length}건</h3><p class="sub">동의 미확인 및 유효하지 않은 번호는 제외합니다. 중복 번호 ${rows.length-nums.length}건 제외</p>
    ${draft.warnings.length?'<div class="alert"><pre>'+esc(draft.warnings.join('\n'))+'</pre>명단을 수정한 뒤 완료해 주세요.</div>':''}
    ${membersOf(s.programId).map(m=>by('participants',m.participantId)).filter(invalid).map(p=>button(esc(p.name)+' 수정','editParticipant',p.id)).join('')}
    ${table(['참여자명','번호','개별 복사'],rows.map(r=>{const i=draft.rows.indexOf(r);return tr([esc(r.name),esc(phone(r.phone)),draft.stale?'수정 필요':button('번호','copyPhone',i)+button('문구','copyItem',i)])}),'복사 가능한 번호가 없습니다. 명단과 동의 여부를 확인하세요.')}</section>
    <section class="dock"><div class="sub">${labels[who]}용 · 외부에서 직접 발송 후 완료해 주세요.</div><div class="row">
    ${!draft.stale&&nums.length?button('번호 '+nums.length+'건 복사','copyNumbers',who):''}
    ${draft.stale?'':button('공통 문구 복사','copyGeneric',who)}${finish}</div></section>`;

}

const FORMS = {
  project(p) {
    const calendars = [...S.calendars];
    if (p.calendarId && !calendars.some(c => c.id === p.calendarId)) calendars.push({ id: p.calendarId, name: '현재 지정한 캘린더' });
    return drawer(p.id ? '사업 수정' : '사업 추가', `<form data-form="saveProject"><input type="hidden" name="id" value="${esc(p.id)}">
      <div class="grid">${input('사업명', 'name', p.name, 'text', 'required')}${select('유형', 'type', options(['교육', '행사', '지원사업', '캠프', '기타'], p.type))}
      ${select('구글 캘린더', 'calendarId', '<option value="">지정 안 함</option>' + options(calendars, p.calendarId, c => c.name, c => c.id))}
      ${input('만족도 설문 링크 (있을 때)', 'surveyUrl', p.surveyUrl, 'url')}</div>
      ${S.connected ? '' : '<p class="sub">캘린더를 고르려면 설정에서 구글을 연결해 주세요.</p>'}
      ${p.id ? check('보관 (동기화와 할 일에서 제외)', 'archived', p.archived) : ''}${formButtons(p.id)}
      ${p.id ? button('사업 삭제', 'deleteProject', p.id, 'danger') : ''}</form>`);
  },
  participant(p) {
    const own = tab === 'project' ? S.programs.filter(g => g.projectId === projectId) : S.programs;
    const current = tab === 'project' && compose ? by('schedules', compose.scheduleId)?.programId : '';
    return drawer(p.id ? '참여자 수정' : '참여자 추가', `<form data-form="saveParticipant"><input type="hidden" name="id" value="${esc(p.id)}">
      <div class="grid">${input('이름', 'name', p.name, 'text', 'required')}${input('본인 휴대폰', 'phone', p.phone, 'tel')}
      ${input('보호자 이름', 'guardianName', p.guardianName)}${input('보호자 휴대폰', 'guardianPhone', p.guardianPhone, 'tel')}
      ${input('소속', 'organization', p.organization)}${input('메모', 'memo', p.memo)}
      ${own.length ? select('프로그램에 넣기', 'programId', '<option value="">선택 안 함</option>' + options(own, current, programLabel, x => x.id)) + input('역할', 'role', '', 'text', 'placeholder="참가자"') : ''}</div>
      ${check('미성년자 (보호자도 대상에 포함)', 'isMinor', p.isMinor)}${check('개인정보 수집 동의 받음', 'consent', p.consent)}
      ${formButtons(p.id)}</form>`);
  },
};

function render() {
  const current = tab === 'project' ? 'projects' : tab==='import'?'people':tab;
  $('#nav').innerHTML = TABS.map(([id, label]) => `<button data-tab="${id}" class="${current === id ? 'on' : ''}">${label}</button>`).join('');
  $('#main').innerHTML = VIEWS[tab]() + (edit ? FORMS[edit.kind](edit.item) : '');
}

async function loadDraft(regenerate) {
  const seq = ++draftSeq;
  draft = null;
  draftError = '';
  render();
  if (!compose?.stage) return;
  try {
    const result = await api('draft', { ...compose, regenerate });
    if (seq !== draftSeq) return; // 그 사이 다른 일정을 골랐다
    draft = result;
    if(!numbers('self').length&&numbers('guardian').length)who='guardian';
  } catch (e) {
    if (seq !== draftSeq) return;
    draftError = e.message;
  }
  render();
}

// 남은 날짜에 맞는 안내 구분
function stageFor(s) {
  const left = dday(s.date);
  if (left < 0) return project(s.projectId).surveyUrl ? 'SURVEY' : '';
  return left === 0 ? 'D0' : left === 1 ? 'D1' : 'D3';
}

function openSchedule(scheduleId, stage) {
  const s = by('schedules', scheduleId);
  who="self"; window.scrollTo(0,0);
  compose = { scheduleId, stage: stage ?? stageFor(s) };
  projectId = s.projectId;
  tab = 'project';
  editorOpen = false;
  return loadDraft();
}

async function copy(text) {
  if (!text) return toast('복사할 내용이 없습니다.', true);
  try { await navigator.clipboard.writeText(text); toast('복사했습니다.'); }
  catch { toast('복사하지 못했습니다. 직접 선택해 복사해 주세요.', true); }
}

const openEdit = (kind, item) => { edit = { kind, item }; render(); window.scrollTo(0, 0); };
const newProject = async () => {
  if (S.connected && !S.calendars.length) await act('loadCalendars');
  openEdit('project', {});
};
const remove = (action, message) => async id => {
  if (!confirm(message)) return;
  edit = null;
  if (action === 'deleteProject') { tab = 'home'; compose = draft = null; }
  await act(action, { id }, '삭제했습니다.');
};

const numbers=k=>[...new Set(draft.rows.filter(r=>r.eligible&&r.recipient===k).map(r=>r.phone))];
function transfer(mode) {
  const form=makeForm(draft,who);
  if(form.error)return toast(form.error,true);
  if(mode==='text')return copy(form.text);
  const data=[['수신번호','이름'],...form.rows];
  if(mode==='table')return copy(data.map(([n,name])=>[phone(n),name].join('\t')).join('\r\n'));
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([workbook(data)],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
  link.download='솔라피_'+labels[who]+'_'+by('schedules',compose.scheduleId).date+'_'+compose.stage+'.xlsx';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}
const DO = {
  solapiText:()=>transfer('text'),
  solapiFile:()=>transfer('file'),
  solapiTable:()=>transfer('table'),
  filter:k=>{filter=k;render()},
  calendar:()=>{tab='calendar';render()},
  month:v=>{monthOffset=Number(v)?monthOffset+Number(v):0;render()},
  issues:()=>{issueOnly=!issueOnly;render()},
  importList:()=>{tab='import';render()},
  acknowledge:id=>act('acknowledge',{id}),
  finish:async group=>{
    const key=compose.scheduleId+':'+compose.stage;
    const done=!(S.done[key]||(group&&S.done[key+':'+group]));
    if(done&&group&&!confirm(labels[group]+' '+numbers(group).length+'건을 외부에서 발송하셨나요?'))return;
    await act('setDone',{key,done,group});
    if(done&&group&&!S.done[key]&&S.done[key+':'+group]){
      who=group==='self'?'guardian':'self';render();toast(labels[who]+' 안내가 남았습니다.');
    }
  },
  cancelEdit: () => { edit = null; render(); },
  done: async key => { await act('setDone', { key, done: true }); },
  undone: async key => { await act('setDone', { key, done: false }); },
  task: key => {
    const i = key.lastIndexOf(':');
    return openSchedule(key.slice(0, i), key.slice(i + 1));
  },
  openProject: id => {
    projectId = id;
    tab = 'project';
    compose = draft = null;
    const next = nextOf(id);
    if (next) return openSchedule(next.id);
    render();
  },
  goHome: () => { tab = 'home'; reload(); },
  goSettings: () => { tab = 'settings'; render(); },
  sync: () => act('sync', {}, '동기화했습니다.'),
  stage: k => { compose.stage = k; return loadDraft(); },
  who: k => { who = k; editorOpen = !!$('#editor')?.open; render(); },
  regenerate: () => {
    if (draft.source === 'edited' && !confirm('직접 고친 문구를 덮어쓸까요?')) return;
    return loadDraft(true);
  },
  openSchedule: id => openSchedule(id),
  newProject,
  editProject: async id => {
    if (S.connected && !S.calendars.length) await act('loadCalendars');
    openEdit('project', by('projects', id));
  },
  newParticipant: () => openEdit('participant', {}),
  editParticipant: id => openEdit('participant', by('participants', id)),
  deleteProject: remove('deleteProject', '사업과 그 프로그램을 모두 삭제할까요? 구글 캘린더의 일정은 그대로 남습니다.'),
  deleteParticipant: remove('deleteParticipant', '참여자를 삭제할까요?'),
  removeMember: v => { const [programId, participantId] = v.split('|'); return act('setMember', { programId, participantId, remove: true }); },
  disconnect: () => confirm('구글 연결을 해제할까요?') && act('disconnect', {}, '연결을 해제했습니다.'),
  notify: async () => { await Notification.requestPermission(); render(); announce(); },
  commitCsv: async () => {
    if (await act('importCsv', { data: upload.data, commit: true }, '저장했습니다.')) { upload = null; render(); }
  },
  cancelCsv: () => { upload = null; render(); },
  copyGeneric: k => copy(draft.generic[k]),
  copyItem: i => copy(draft.rows[i].text),
  copyPhone: i => copy(draft.rows[i].phone),
  copyNumbers:k=>copy(numbers(k).join(', ')),
};

document.addEventListener('input',e=>{if(e.target.closest('#editor'))dirty=true});
window.addEventListener('beforeunload',e=>{if(dirty){e.preventDefault();e.returnValue=''}});
document.addEventListener('click', e => {
  if(dirty&&e.target.closest('[data-do^="solapi"],[data-do^="copy"],[data-do="finish"]')){
    toast('수정 중인 문구를 먼저 저장해 주세요.',true);return;
  }
  if(dirty&&e.target.closest('[data-do],[data-tab]')){
    if(!confirm('저장하지 않은 문구가 있습니다. 변경 사항을 버릴까요?'))return;
    dirty=false;
  }
  const nav = e.target.closest('[data-tab]');
  if (nav) { ++draftSeq; filter='open'; tab = nav.dataset.tab; edit = null; compose = draft = null; return reload(); }
  const el = e.target.closest('[data-do]');
  if (el) DO[el.dataset.do](el.dataset.id);
});

document.addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.target;
  const values = Object.fromEntries(new FormData(form));
  for (const box of form.querySelectorAll('input[type=checkbox]')) values[box.name] = box.checked;
  const action = form.dataset.form;
  if (action === 'search') { search = values.q; return render(); }
  // 실패하면 입력한 내용을 지우지 않는다
  try {
    const result = await api(action, action === 'saveDraft' ? { ...values, ...compose } : values);
    if (action === 'saveParticipant' && values.programId) {
      await api('setMember', { programId: values.programId, participantId: result.id, role: values.role });
    }
    dirty=false;
    edit = null;
    editorOpen = false;
    await reload();
    toast('저장했습니다.');
    if (tab !== 'project') return;
    if (compose && by('schedules', compose.scheduleId)) await loadDraft();
    else await DO.openProject(projectId);
  } catch (err) {
    toast(err.message, true);
  }
});

const base64 = file => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result.split(',')[1] || '');
  reader.onerror = reject;
  reader.readAsDataURL(file);
});

document.addEventListener('change', async e => {
  if (!e.target.matches('[data-upload]')) return;
  const file = e.target.files[0];
  if (!file) return;
  try {
    const data = await base64(file);
    upload = { data, result: await api('importCsv', { data }) };
    render();
  } catch (err) {
    toast(err.message, true);
  }
});

// 오늘 할 일 PC 알림 (화면이 열려 있을 때)
function announce() {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const due = S.tasks.filter(t => t.today && !t.done);
  let last = '';
  try { last = localStorage.getItem('announced') || ''; } catch {}
  const mark = S.now.date + ':' + due.map(t => t.key).join(',');
  if (!due.length || last === mark) return;
  new Notification(`오늘 할 일 ${due.length}건`, { body: due.map(t => `${t.label} ${t.programName}`).join('\n') });
  try { localStorage.setItem('announced', mark); } catch {}
}

reload().then(announce);
// 입력 중인 화면은 건드리지 않고 홈만 새로 읽는다
setInterval(async () => {
  if (tab === 'home' && !edit) await reload();
  else if(tab==='project'&&compose&&draft&&!edit&&!dirty){
    const next=await (await fetch('/api/state')).json();
    if(tab!=='project'||!compose||edit||dirty)return;
    const current=next.schedules.find(s=>s.id===compose.scheduleId);
    if(!current){tab='home'; S=next;render();toast('일정이 삭제되었습니다.',true)}
    else if(next.now.date!==S.now.date||JSON.stringify(current)!==JSON.stringify(by('schedules',current.id))){
      S=next;draft=null;draftError='일정이 변경되었습니다. 일정을 다시 선택하세요.';render();
    }
  }
  announce();
}, 60e3);
