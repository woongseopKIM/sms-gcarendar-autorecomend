// 구글 로그인(데스크톱 앱, 루프백 + PKCE)과 캘린더 읽기
import { createHash, randomBytes } from 'node:crypto';
import { kstNow, addDays } from './logic.js';

const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/calendar/v3';
export const SCOPES = [
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  'https://www.googleapis.com/auth/calendar.events.readonly',
];

export class GoogleError extends Error {
  constructor(message, { status, code } = {}) { super(message); this.status = status; this.code = code; this.user = true; }
}

export function createPkce() {
  const verifier = randomBytes(48).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url'), state: randomBytes(16).toString('hex') };
}

export function authUrl({ clientId, redirectUri, challenge, state }) {
  return `${AUTH}?${new URLSearchParams({
    client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: SCOPES.join(' '),
    code_challenge: challenge, code_challenge_method: 'S256', state, access_type: 'offline', prompt: 'consent',
  })}`;
}

export function createGoogle(settings, fetchImpl = fetch) {
  let access = null; // { token, until }

  async function request(url, options = {}) {
    let res, data;
    try {
      res = await fetchImpl(url, { ...options, signal: AbortSignal.timeout(20000) });
      data = await res.json();
    } catch (e) {
      throw new GoogleError(`구글에 연결하지 못했습니다 (${e.message})`);
    }
    if (!res.ok) {
      const code = typeof data.error === 'string' ? data.error : data.error?.status;
      throw new GoogleError(data.error_description || data.error?.message || `구글 오류 ${res.status}`, { status: res.status, code });
    }
    return data;
  }

  const token = params => request(TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: String(new URLSearchParams({ client_id: settings.googleClientId, client_secret: settings.googleClientSecret, ...params })),
  });

  async function accessToken() {
    if (access && access.until > Date.now()) return access.token;
    const data = await token({ grant_type: 'refresh_token', refresh_token: settings.googleRefreshToken });
    access = { token: data.access_token, until: Date.now() + (data.expires_in - 60) * 1000 };
    return access.token;
  }

  const get = async (path, params) => request(`${API}/${path}?${new URLSearchParams(params)}`, {
    headers: { Authorization: `Bearer ${await accessToken()}` },
  });

  // 마지막 페이지까지 읽는다
  async function pages(path, params) {
    const items = [];
    let pageToken;
    for (let i = 0; i < 50; i++) {
      const data = await get(path, pageToken ? { ...params, pageToken } : params);
      items.push(...(data.items || []));
      pageToken = data.nextPageToken;
      if (!pageToken) return { items, syncToken: data.nextSyncToken };
    }
    throw new GoogleError('캘린더의 일정이 너무 많아 다 읽지 못했습니다.');
  }

  return {
    exchange: async ({ code, verifier, redirectUri }) => {
      access = null;
      const data = await token({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri });
      if (!data.refresh_token) throw new GoogleError('구글이 갱신 토큰을 주지 않았습니다. 다시 연결해 주세요.');
      return data.refresh_token;
    },
    calendars: async () => (await pages('users/me/calendarList', {})).items.map(c => ({ id: c.id, name: c.summaryOverride || c.summary })),
    // syncToken 이 있으면 변경분만 받는다. timeMin/timeMax 는 syncToken 과 함께 쓸 수 없어 쓰지 않는다
    events: (calendarId, syncToken) => pages(`calendars/${encodeURIComponent(calendarId)}/events`, {
      singleEvents: 'true', maxResults: '2500', ...(syncToken ? { syncToken } : {}),
    }),
  };
}

// 구글 일정 하나를 프로그램의 일정 형태로 바꾼다
export function parseEvent(event) {
  const moment = x => {
    if (x?.date) return { date: x.date, time: '' };
    if (!x?.dateTime) return null;
    return kstNow(Date.parse(x.dateTime));
  };
  const start = moment(event.start), end = moment(event.end);
  if (!start) return null;
  // 종일 일정의 end.date 는 다음 날이다
  const endDate = end ? (event.end.date ? addDays(end.date, -1) : end.date) : start.date;
  const description = String(event.description || '').replace(/<br\s*\/?>|<\/(p|div|li)>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ');
  return {
    title: String(event.summary || '').trim() || '(제목 없음)',
    date: start.date,
    endDate: endDate > start.date ? endDate : '',
    startTime: start.time,
    endTime: end?.time || '',
    place: String(event.location || '').trim(),
    supplies: description.match(/^\s*준비물\s*[:：]\s*(.+)$/m)?.[1].trim() || '',
  };
}
