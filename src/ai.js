// Gemini REST API · 서버에서만 호출


const SYSTEM = `교육·행사 안내 문자에 쓸 짧고 정중한 한국어 인사말을 작성합니다.
self는 참여자용으로 "{이름}님", guardian은 "{이름} 학생 보호자님"으로 시작합니다.
일정 안내는 일정 확인 요청, 만족도 조사는 참여 감사 및 설문 요청을 씁니다.
두 문장 이내로 쓰고, 실제 이름, 기관명, 일정, 시간, 장소, 준비물, 연락처, 링크는 작성하지 않습니다.
구체적인 정보는 PC에서 별도 추가합니다.`;

const SCHEMA = {
  type: 'object',
  properties: { self: { type: 'string' }, guardian: { type: 'string' } },
  required: ['self', 'guardian'],
  additionalProperties: false,
};

export async function writeDraft(info, apiKey, request=fetch) {
  if (!apiKey) throw Error('Gemini 키 미설정');
  // Only closed-set values can cross the API boundary.
  const safe={안내구분:info.안내구분==='만족도 조사'?'만족도 조사':'일정 안내',
    사업유형:['교육','행사','캠프','지원사업'].includes(info.사업유형)?info.사업유형:'기타'};
  let res;
  try {
    res=await request('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent',{
      method:'POST', signal:AbortSignal.timeout(25000),
      headers:{'Content-Type':'application/json','x-goog-api-key':apiKey},
      body:JSON.stringify({
        systemInstruction:{parts:[{text:SYSTEM}]},
        contents:[{role:'user',parts:[{text:JSON.stringify(safe)}]}],
        generationConfig:{responseMimeType:'application/json',responseJsonSchema:SCHEMA,temperature:0.3}
      })
    });
  } catch {throw Error('Gemini 연결 실패')}
  if(!res.ok) throw Error(res.status===429?'Gemini 사용 한도 초과':'Gemini 요청 실패 ('+res.status+')');
  let draft;
  try {
    const c=(await res.json()).candidates[0];
    if(c.finishReason!=='STOP')throw Error();
    draft=JSON.parse(c.content.parts.filter(p=>!p.thought).map(p=>p.text).join(''));
    if(typeof draft.self!=='string'||typeof draft.guardian!=='string')throw Error();
  } catch {throw Error('Gemini 응답 형식 오류')}
  for (const key of ['self', 'guardian']) {
    let text = String(draft[key] || '').trim();
    const prefix=key==='self'?'{이름}님':'{이름} 학생 보호자님';
    if (!text.startsWith(prefix)||/[{}#]|https?:|\d{3}/i.test(text.slice(prefix.length))) {
      throw Error('이름 형식이나 추천 문구를 확인해 주세요.');
    }
    draft[key]=text;
  }
  return {self:draft.self,guardian:draft.guardian};
}
