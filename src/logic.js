// 날짜, 안내 시점, 문구 규칙 (파일·네트워크를 쓰지 않는 순수 함수)

export const STAGES = { D7: 7, D5: 5, D3: 3, D1: 1, D0: 0, SURVEY: null };
export const STAGE_LABEL = { D7: 'D-7', D5: 'D-5', D3: 'D-3', D1: 'D-1', D0: '당일', SURVEY: '만족도 조사' };
export const TYPE_NOTES = {
  교육: '수업 시작 10분 전까지 입실해 주세요.',
  행사: '행사장에서 뵙겠습니다.',
  지원사업: '제출 서류와 기한을 다시 확인해 주세요.',
  캠프: '집합 시간과 개인 준비물을 꼭 확인해 주세요.',
  기타: '일정에 참고해 주세요.',
};
export const COMMON_TAIL = '문의는 전화로 부탁드립니다.';

// 한국 시간 기준 { date: 'YYYY-MM-DD', time: 'HH:MM' }
export function kstNow(now = Date.now()) {
  const s = new Date(now + 9 * 3600e3).toISOString();
  return { date: s.slice(0, 10), time: s.slice(11, 16) };
}

export function addDays(date, n) {
  return new Date(Date.parse(date + 'T00:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
}

export function diffDays(from, to) {
  return Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400e3);
}

const byStart = (a, b) => (a.date + (a.startTime || '')).localeCompare(b.date + (b.startTime || ''));

// 오늘 할 일과 지난 할 일 계산
export function computeTasks(db, now = kstNow()) {
  const tasks = [];
  for (const program of db.programs) {
    const project = db.projects.find(p => p.id === program.projectId);
    if (!project || project.archived) continue;
    const list = db.schedules.filter(s => s.programId === program.id).sort(byStart);
    if (!list.length) continue;

    for (const s of list) {
      const left = diffDays(now.date, s.date);
      if (left < 0) continue;
      const added = s.addedDate || now.date;
      const arrived = ['D7', 'D5', 'D3', 'D1', 'D0']
        .map(stage => ({ stage, due: addDays(s.date, -STAGES[stage]) }))
        .filter(x => x.due <= now.date);
      let shown = arrived.filter(x => x.due >= added);
      // 늦게 추가된 일정: 지난 단계는 만들지 않되, D-3 이내면 현재 단계는 보여준다
      if (!shown.length && left <= 3 && arrived.length) shown = [arrived.at(-1)];
      for (const x of shown) tasks.push(makeTask(db, project, program, s, x.stage, x.due, now));
    }

    if (project.surveyUrl) {
      const last = list.at(-1);
      const endDate = last.endDate || last.date;
      const ended = now.date > endDate || (now.date === endDate && now.time >= (last.endTime || '23:59'));
      if (ended && diffDays(endDate, now.date) <= 14) {
        tasks.push(makeTask(db, project, program, last, 'SURVEY', endDate, now));
      }
    }
  }
  return tasks.sort((a, b) => a.due.localeCompare(b.due) || a.date.localeCompare(b.date));
}

function makeTask(db, project, program, s, stage, due, now) {
  const key = `${s.id}:${stage}`;
  return {
    key, stage, due, label: STAGE_LABEL[stage], scheduleId: s.id, projectId: project.id, date: s.date, startTime: s.startTime,
    projectName: project.name, programName: program.name,
    today: due === now.date,
    done: !!db.done[key],
  };
}

const WEEK = '일월화수목금토';
export function formatDay(date) {
  const d = new Date(date + 'T00:00:00Z');
  return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일(${WEEK[d.getUTCDay()]})`;
}

export function formatWhen(s) {
  let text = formatDay(s.date);
  if (s.endDate) text += `~${formatDay(s.endDate)}`;
  if (s.startTime) text += ` ${s.startTime}${s.endTime ? '~' + s.endTime : ''}`;
  return text;
}

// 문구의 날짜 표현은 단계 이름이 아니라 실제 남은 날짜로 정한다
export function relativeDay(today, date) {
  const left = diffDays(today, date);
  if (left === 0) return '오늘';
  if (left === 1) return '내일';
  if (left === 2 || left === 3) return `${left}일 뒤`;
  return formatDay(date);
}

// AI를 쓰지 않을 때의 기본 문구. {이름}, {설문링크}는 남겨 둔다
export function templateDraft({ stage, project, program, schedule, today }) {
  const head = who => `[${project.name}] ${who}, `;
  const build = who => {
    if (stage === 'SURVEY') {
      return [`${head(who)}${program.name}에 참여해 주셔서 감사합니다.`, '만족도 조사에 응해 주세요.', '{설문링크}', COMMON_TAIL].join('\n');
    }
    const when = relativeDay(today, schedule.date);
    const lead = when === '오늘' ? `오늘은 ${program.name} 날입니다.` : `${when} ${program.name} 일정이 있습니다.`;
    return [
      head(who) + lead,
      `일시: ${formatWhen(schedule)}`,
      schedule.place && `장소: ${schedule.place}`,
      when !== '오늘' && schedule.supplies && `준비물: ${schedule.supplies}`,
      when !== '오늘' && (TYPE_NOTES[project.type] || TYPE_NOTES.기타),
      COMMON_TAIL,
    ].filter(Boolean).join('\n');
  };
  return { self: build('{이름}님'), guardian: build('{이름} 학생 보호자님') };
}

// All free-form event fields are merged locally after the recommendation.
export function assembleDraft(ctx, intro) {
  const { project, program, schedule, stage, today } = ctx;
  const details = stage==='SURVEY' ? [program.name, '{설문링크}'] : [
    relativeDay(today,schedule.date)+' · '+program.name, '일시: '+formatWhen(schedule),
    schedule.place && '장소: '+schedule.place,
    schedule.supplies && '준비물: '+schedule.supplies,
  ];
  const build = greeting => ['['+project.name+'] '+greeting,...details,COMMON_TAIL].filter(Boolean).join('\n');
  return {self:build(intro.self),guardian:build(intro.guardian)};
}

export const personalize = (text, { name, surveyUrl }) =>
  text.replaceAll('{이름}', () => name).replaceAll('{설문링크}', () => surveyUrl || '');

// 여러 명에게 한 번에 보낼 때 쓰는 이름 없는 문구
export const genericText = (text, surveyUrl) => personalize(
  text.replaceAll('{이름} 학생 보호자님', '보호자님').replaceAll('{이름}님', '참여자님'),
  { name: '참여자', surveyUrl },
);

export function normalizePhone(value) {
  let digits = String(value ?? '').replace(/\D/g, '');
  if (digits.startsWith('82')) digits = '0' + digits.slice(2);
  // 엑셀이 지운 앞자리 0 복원
  if (/^1[016789]\d{7,8}$/.test(digits)) digits = '0' + digits;
  return digits;
}
export const isMobile = p => /^01[016789]\d{7,8}$/.test(p);

// 받는 사람 목록. 미성년자는 보호자를 항상 함께 포함한다.
export function recipientsFor(participant) {
  const self = isMobile(participant.phone || '') ? [{ recipient: 'self', phone: participant.phone }] : [];
  if (participant.isMinor) {
    if (!isMobile(participant.guardianPhone || '')) {
      return { list: [], error: `${participant.name}: 보호자 휴대폰 번호가 없습니다.` };
    }
    return { list: [...self, { recipient: 'guardian', phone: participant.guardianPhone }] };
  }
  return self.length ? { list: self } : { list: [], error: `${participant.name}: 휴대폰 번호가 없습니다.` };
}
