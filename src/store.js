// data/db.json 에 저장한다. 임시 파일에 쓰고 바꿔치기해 중간에 꺼져도 깨지지 않게 한다.
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';

const EMPTY = () => ({
  version: 2,
  projects: [], programs: [], schedules: [], participants: [], members: [],
  drafts: {}, done: {},
  settings: { googleRefreshToken: '' },
});

// 이전 버전(문자 발송 방식)의 데이터: 명단과 사업·프로그램만 가져온다
function migrate(old) {
  const db = EMPTY();
  const programs = old.programs || [];
  db.projects = (old.projects || []).map(p => ({
    id: p.id, name: p.name, type: p.type, archived: !!p.archived, calendarId: '',
    surveyUrl: programs.find(g => g.projectId === p.id && g.surveyEnabled && g.surveyUrl)?.surveyUrl || '',
  }));
  db.programs = programs.map(g => ({ id: g.id, projectId: g.projectId, name: g.name }));
  db.participants = old.participants || [];
  db.members = old.members || [];
  return db;
}

export function openStore(dir) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'db.json');
  let db = EMPTY();
  if (existsSync(file)) {
    const saved = JSON.parse(readFileSync(file, 'utf8')); // 손상되면 덮어쓰지 않고 시작을 멈춘다
    if (saved.version === 2) {
      db = { ...db, ...saved, settings: { ...db.settings, ...saved.settings } };
      copyFileSync(file, join(dir, 'db.backup.json'));
    } else {
      copyFileSync(file, join(dir, 'db.v1.json'));
      db = migrate(saved);
    }
  }
  return {
    db,
    save() {
      writeFileSync(file + '.tmp', JSON.stringify(db, null, 1), { mode: 0o600 });
      renameSync(file + '.tmp', file);
    },
  };
}
