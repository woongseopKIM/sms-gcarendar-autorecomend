# SPEC · 구조와 데이터 처리 규칙

기준일 2026-12-30 · [실행 안내](README.md) · [요구사항](PRD.md) · [검증과 남은 일](TASKS.md)

## 1. 한 건의 문자가 만들어지는 과정

```mermaid
flowchart TD
  C["Google Calendar"] -->|읽기 전용| S["로컬 Node 서버"]
  S <-->|일정과 명단, 초안, 완료 기록| D["PC의 비공개 JSON"]
  S -->|안내 구분과 사업 유형| G["Gemini"]
  G -->|두 대상의 추천 표현| L["서버에서 일정 정보 결합"]
  S -->|기본 문구 또는 수정본| L
  L --> B["브라우저에서 대상별 양식 생성"]
  B -->|치환 문구와 엑셀| U["관리자 검토"]
  U -->|직접 붙여넣기와 업로드| P["솔라피"]
```

브라우저와 Node 서버는 같은 PC에서 동작합니다. Gemini 요청 경로와 솔라피 자료 생성 경로는 분리합니다. 서버에는 솔라피 인증값이나 발송 API가 없습니다. 실제 명단이 솔라피에 전달되는 시점은 관리자가 파일을 올릴 때입니다.

## 2. 수정하려는 기능별 진입점

| 파일 | 담당 기능과 주요 함수 |
|---|---|
| [server.js](server.js) | .env 로딩, 저장 경로, 루프백 HTTP, 정적 파일 허용 목록, OAuth 콜백, 60초 동기화 |
| [src/google.js](src/google.js) | createPkce, authUrl, createGoogle, parseEvent. 토큰 교환과 일정 정규화 |
| [src/actions.js](src/actions.js) | createActions가 상태와 요청을 관리합니다. syncProject, importCsv, context, draft, recipients, setDone 순으로 추적합니다. |
| [src/logic.js](src/logic.js) | computeTasks, relativeDay, assembleDraft, templateDraft, personalize, recipientsFor. 업무 규칙과 로컬 치환 |
| [src/ai.js](src/ai.js) | writeDraft. Gemini 요청 필드 제한, 응답 형식과 호칭 검증 |
| [src/files.js](src/files.js) | CSV 인코딩 판별, 파싱, 내보내기 |
| [src/store.js](src/store.js) | openStore. JSON 버전 처리, 백업, 임시 파일 저장 후 교체 |
| [public/app.js](public/app.js) | VIEWS, composer, loadDraft, transfer, announce. 화면과 사용자 동작 |
| [public/export.js](public/export.js) | makeForm은 대상별 명단을 정리하고 workbook은 브라우저에서 XLSX 바이트를 생성합니다. |
| [public/index.html](public/index.html) · [public/style.css](public/style.css) | 모듈 로딩, 내비게이션, 업무 목록, 문자 준비 화면과 작은 화면 배치 |
| [test/app.test.js](test/app.test.js) | 임시 저장소와 모의 Google·AI 응답을 사용하는 회귀 테스트 |

## 3. 저장과 실행 경계

Node.js 24 이상, ES 모듈, 외부 npm 의존성 없음. 서버는 127.0.0.1에 바인딩합니다. 기본 포트는 4322입니다. 환경값은 server.js에서 루트 .env를 parseEnv로 읽습니다. 셸에 환경변수만 지정하는 방식은 현재 지원하지 않습니다.

| 위치 | 저장 항목 | 주의 |
|---|---|---|
| .env | GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GEMINI_API_KEY, PORT | 유일한 Git 제외 규칙입니다. 빈 양식만 .env.example에 둡니다. |
| ../ScheduleGoogle-private/db.json | 버전 2 상태, OAuth 클라이언트 식별자와 갱신 토큰 | 평문입니다. 동일 상위 폴더의 복사본은 저장 파일을 공유합니다. |
| 같은 비공개 폴더 | db.backup.json, db.v1.json, db.json.tmp | 기존 버전 2 DB를 열면 백업을 갱신합니다. 버전 1 이전 시 원본을 별도로 남깁니다. 백업도 비공개입니다. |
| 브라우저 | 알림 중복 방지 값, 현재 화면의 명단과 초안 | 클립보드와 다운로드 파일은 브라우저 밖에도 남을 수 있습니다. |

서버의 작업 큐는 같은 프로세스의 쓰기를 직렬화합니다. 프로세스 간 잠금 기능은 없습니다. 기존 data/db.json이 프로젝트 안에 남아 있으면 기동을 중단합니다. 이전 순서는 [README](README.md)에 있습니다.

### 데이터 관계

| 컬렉션 | 키와 관계 | 변경 시 영향 |
|---|---|---|
| projects | 사업 ID, calendarId, surveyUrl, syncToken, archived | 보관하면 정기 동기화와 할 일 계산에서 제외합니다. |
| programs | 사업 ID와 일정 제목으로 프로그램을 찾습니다. | 제목이 달라지면 별도 프로그램입니다. 기존 프로그램에 일정이 없으면 명단 이동 기능을 사용합니다. |
| schedules | 사업 ID와 Google 이벤트 ID를 ~로 연결합니다. programId를 참조합니다. | 날짜, 시작·종료 시간, 장소, 준비물과 변경 내역 review를 보관합니다. |
| participants | 참여자 ID, 본인·보호자 정보, 동의 여부 | CSV 갱신 기준은 이름과 본인 번호입니다. 본인 번호가 없으면 보호자 번호를 씁니다. |
| members | programId와 participantId, 역할 | 같은 프로그램의 회차가 명단을 공유합니다. |
| drafts | 일정ID:단계 | self, guardian, source, basis를 저장합니다. 기본 문구는 저장하지 않습니다. |
| done | 일정ID:단계 및 뒤에 :self 또는 :guardian을 붙인 키 | 대상별 완료와 단계 전체 완료를 별도로 기록합니다. |

## 4. 캘린더에서 할 일까지 · F01–F03, F09

- 데스크톱 OAuth와 PKCE, state 검사를 사용합니다. 범위는 calendar.calendarlist.readonly와 calendar.events.readonly입니다. 콜백은 http://127.0.0.1:4322/oauth/callback 이며 설정 포트를 따릅니다.
- 시작 시와 매 60초에 연결된 활성 사업을 동기화합니다. 처음에는 전체 조회하고 이후 syncToken을 사용합니다. HTTP 410이면 전체 재조회합니다. invalid_grant이면 재연결을 안내합니다.
- 반복 일정은 singleEvents로 회차별 조회합니다. 취소된 건과 조회 중 발견한 종료일이 60일보다 오래된 건을 제거합니다. 전체 조회에서 사라진 일정도 정리합니다. 매일 모든 과거 데이터를 삭제하는 정책은 아닙니다.
- 날짜는 한국 시간 기준입니다. 종일 일정의 종료일은 Google의 배타적 종료일에서 하루를 뺍니다. 설명에서 ‘준비물:’로 시작하는 줄을 읽습니다.
- computeTasks는 D7, D5, D3, D1, D0 중 등록일 이후 도래한 단계를 표시합니다. 늦게 등록돼 표시할 단계가 없고 3일 이내라면 최근 도래 단계 하나를 표시합니다. 날짜 표현은 실제 남은 일수로 계산합니다. 지난 업무는 현재 계산되는 업무 중 기한을 넘긴 건이며 영구 발송 이력이 아닙니다.
- 설문 업무는 설문 URL이 있는 프로그램의 마지막 회차 종료 시각부터 종료일과의 차이가 14일 이하일 때 표시합니다. 종료 시간이 없으면 23시 59분을 사용합니다.
- date, endDate, startTime, endTime, place, supplies 중 하나라도 변경되면 해당 일정의 완료 키를 지웁니다. 기존 처리 기록이 있으면 review에 변경 전후를 남깁니다. acknowledge는 review만 제거합니다. 제목만 바뀌면 이 비교에 포함되지 않습니다.

## 5. AI 경계와 치환 순서 · F04–F07

**외부 요청에 허용하는 업무 데이터는 다음 두 필드뿐입니다.** actions.js가 두 항목을 골라 전달하고 ai.js가 다시 허용값을 검사합니다. 전체 ctx, 일정 객체, 명단 또는 이전 초안을 프롬프트에 넣지 않습니다.

```json
{"안내구분":"일정 안내","사업유형":"캠프"}
```

1. 안내 구분은 일정 안내 또는 만족도 조사입니다. 사업 유형은 교육·행사·지원사업·캠프·기타 중 하나입니다. Gemini 3.1 Flash-Lite에 고정 지시문과 두 분류를 전달합니다.
2. 응답 self는 {이름}님, guardian은 {이름} 학생 보호자님으로 시작해야 합니다. 키 누락, 25초 제한 초과, 429, 잘못된 응답은 templateDraft로 대체합니다. AI가 생성한 텍스트에 일정 필드나 설문 URL을 요청하지 않습니다.
3. assembleDraft가 PC에서 사업명과 일정 상세 또는 설문 자리를 결합합니다. basis는 버전, 일정 정보, 설문 URL을 묶어 변경 여부를 비교합니다. 변경된 AI 초안은 재생성합니다. 직접 고친 초안은 stale로 표시하고 저장 또는 재생성 전 맞춤 자료 생성을 막습니다.
4. recipients는 프로그램 명단을 읽어 본인과 보호자 행을 만듭니다. 동의 여부는 eligible로 전달합니다. 로컬 API 응답에는 미동의 행도 존재하므로 내보내기에서 반드시 다시 검사합니다.
5. 개인별 문구에는 학생 실명을 넣고 공통 문구에는 일반 호칭을 씁니다. 솔라피 문구에만 #{이름}을 남깁니다. 설문 URL은 로컬에서 치환합니다. 편집기에 붙여넣은 #{이름}은 저장할 때 {이름}으로 정규화합니다.
6. makeForm은 선택 그룹, 동의, 번호 형식을 검사하고 번호별 이름을 묶습니다. 같은 번호와 같은 이름은 한 번만 내보냅니다. 다른 이름이 같은 번호에 연결되면 보호자는 가운데점으로 결합하고 참여자는 맞춤 양식 생성을 막습니다. 이름 변수 누락, 미해결 중괄호, 위험한 이름 시작 문자도 오류로 처리합니다.
7. workbook은 수신번호와 이름을 수식 없는 문자열 셀로 기록해 맨 앞 0을 유지합니다. 표 복사는 탭·줄바꿈으로 구분하고 전화번호에 하이픈을 넣습니다. 솔라피에 자료를 자동 전송하는 코드는 없습니다.

**CSV 입력과 XLSX 출력은 서로 다른 양식입니다.** 입력은 /template/roster.csv를 기준으로 UTF-8과 CP949를 처리합니다. 이름·미성년여부 열이 필수이며 성인은 본인 번호, 미성년자는 보호자 번호가 필요합니다. 프로그램명을 지정하면 사업명도 필수입니다. 미리보기에서는 DB를 복원하고 저장 요청에서만 정상 행을 반영합니다. 출력에는 역할, 소속, 동의 여부, 메모를 넣지 않습니다.

## 6. 로컬 API와 완료 처리 · F08

| 경로 | 동작 |
|---|---|
| GET /api/state | 현재 업무와 명단을 반환합니다. API 키, OAuth 비밀값, 갱신·동기화 토큰과 저장된 초안 목록은 제외합니다. |
| GET /auth/google, GET /oauth/callback | 인증을 시작하고 코드를 교환합니다. |
| GET /template/roster.csv | 명단 입력 양식을 내려받습니다. |
| POST /api/동작명 | JSON 요청입니다. 아래 이름은 src/actions.js의 actions 허용 목록과 일치합니다. |

| 동작명 | 입력 또는 사용 목적 |
|---|---|
| loadCalendars, sync, disconnect | 캘린더 목록 조회, 즉시 동기화, 연결 해제 |
| saveProject, deleteProject | 로컬 사업 저장과 삭제 |
| saveParticipant, deleteParticipant, setMember, moveMembers | 참여자와 프로그램 배정 관리 |
| importCsv | data는 Base64 문자열입니다. commit이 true일 때 저장합니다. |
| draft, saveDraft | scheduleId와 stage를 전달합니다. 추천 재생성은 regenerate를 사용하고 저장은 self와 guardian 두 문구를 받습니다. |
| acknowledge | id로 변경 확인 표시를 지웁니다. |
| setDone | key, done, group으로 기록합니다. 준비 단계는 그룹 없이, 안내 단계는 self 또는 guardian을 사용합니다. |

화면은 안내 대상이 있고 경고가 없을 때 완료 버튼을 제공합니다. setDone은 그룹이 지정되면 필요한 그룹이 모두 완료됐는지 계산합니다. 기존 전체 완료 건에서 한 그룹을 취소하면 다른 그룹은 유지됩니다. 현재 서버는 그룹 생략을 준비 단계로만 제한하지 않습니다. 이 경계는 [후속 검증](TASKS.md)에 기록했습니다.
