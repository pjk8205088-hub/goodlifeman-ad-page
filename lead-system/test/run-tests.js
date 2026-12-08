// 기획서 12장 검증 시나리오 + 1차 타깃(상위 30 제외·전문대 전체) 분류 시나리오
// 실행: node lead-system/test/run-tests.js
'use strict';
const assert = require('assert');
const { createEnv } = require('./gas-mock');

const results = [];
function test(name, fn) {
  try { fn(); results.push([true, name]); }
  catch (e) { results.push([false, name, e && e.message]); }
}

const base = {
  name: '김OO 교수', organization: 'OO대학교 기계공학과', org_type: 'univ',
  email: 'Prof.Kim@OOuniv.ac.kr', interest: '하루 일과 통합 AI 에이전트 일회성 턴키 구축',
  notes: '연구비로 도입 가능한지 견적 문의드립니다. 보고서 업무가 많습니다.',
  consent_privacy: true, consent_marketing: true, website: '',
  utm_source: 'facebook', utm_medium: 'social', utm_campaign: 'campus_ai_p1', utm_content: 'post01',
  source_url: 'https://example.github.io/campus-ai.html?utm_source=facebook', page: 'campus-ai',
};
const D = (env, s) => new env.Date(Date.parse(s + ':00+09:00'));
const isDate = v => Object.prototype.toString.call(v) === '[object Date]';

function freshEnv(withTelegram = true) {
  const env = createEnv();
  env.props.OWNER_EMAIL = 'owner@example.com';
  env.props.GUIDE_URL = 'https://drive.example.com/guide';
  env.props.DASHBOARD_TOKEN = 'a'.repeat(40);
  if (withTelegram) { env.props.TELEGRAM_BOT_TOKEN = '123:abc'; env.props.TELEGRAM_CHAT_ID = '999'; }
  env.setKst('2026-12-09T10:30'); // 수요일
  return env;
}

/* ───── 12장 시나리오 ───── */
const env = freshEnv();

test('#1 정상 신청 → 저장·동의 2행·알림·자동 회신·텔레그램', () => {
  const r = env.post(base);
  assert.strictEqual(r.ok, true);
  assert.match(r.message, /보내드렸습니다/);
  const [lead] = env.leads();
  assert.strictEqual(env.leads().length, 1);
  assert.strictEqual(lead.email, 'prof.kim@oouniv.ac.kr');
  assert.strictEqual(lead.email_domain_type, '대학');
  assert.strictEqual(lead.segment, 'univ');
  assert.strictEqual(lead.status, 'new');
  assert.match(lead.lead_id, /^L2612091030\d{5}$/);
  assert.ok(isDate(lead.next_send_at));
  assert.strictEqual(lead.next_send_at.getTime() - lead.received_at.getTime(), 3 * 86400000);
  assert.ok(isDate(lead.reconfirm_due));
  assert.strictEqual(lead.utm_content, 'post01');
  assert.strictEqual(lead.consent_text_version, 'v2026-12-08');
  const c = env.consent();
  assert.deepStrictEqual(c.map(x => x.consent_type + ':' + x.value), ['privacy:Y', 'marketing:Y']);
  assert.strictEqual(env.mails.length, 2);
  const owner = env.mails.find(m => m.to === 'owner@example.com');
  assert.strictEqual(owner.replyTo, 'prof.kim@oouniv.ac.kr');
  assert.match(owner.subject, /^\[신규 리드 \d+점·일반대학\(1차\)\]/);
  const guide = env.mails.find(m => m.to === 'prof.kim@oouniv.ac.kr');
  assert.ok(!/광고/.test(guide.subject), '자동 회신 제목에 (광고) 없음');
  assert.match(guide.htmlBody, /drive\.example\.com\/guide/);
  assert.match(guide.htmlBody, /1회 발송/);
  assert.strictEqual(env.fetches.length, 1);
  assert.match(env.fetches[0].url, /api\.telegram\.org\/bot123:abc\/sendMessage/);
  assert.ok(!env.fetches[0].o.payload.text.includes('@'), '텔레그램에 이메일 원문 없음');
});

test('#2 같은 이메일 10분 안 재신청 → 이미 접수, 행 추가 없음', () => {
  env.clearMails();
  env.advanceDays(5 / 1440);
  const r = env.post({ ...base, email: 'prof.kim@oouniv.ac.kr' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.duplicate, true);
  assert.match(r.message, /이미 접수/);
  assert.strictEqual(env.leads().length, 1);
  assert.strictEqual(env.mails.length, 0);
});

test('#3 숨김 칸(website)에 값 → 성공처럼 응답, 저장·메일 없음', () => {
  const r = env.post({ ...base, email: 'bot@spam.com', website: 'http://spam' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(env.leads().length, 1);
  assert.strictEqual(env.mails.length, 0);
});

test('#4 필수 동의 미체크 → 오류', () => {
  const r = env.post({ ...base, email: 'x1@a.ac.kr', consent_privacy: false });
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /필수/);
  assert.strictEqual(env.leads().length, 1);
});

test('#5 잘못된 이메일 형식 → 오류, 저장 없음', () => {
  for (const email of ['abc', 'a@b', 'a@b.c', '@x.ac.kr', 'a b@x.ac.kr', 'a'.repeat(115) + '@x.ac.kr']) {
    const r = env.post({ ...base, email });
    assert.strictEqual(r.ok, false, email);
  }
  assert.strictEqual(env.leads().length, 1);
});

test('#6 성함이 =HYPERLINK(...) → \' 를 붙여 문자로 저장', () => {
  const r = env.post({ ...base, email: 'inj@x.ac.kr', name: '=HYPERLINK("http://evil","클릭")', notes: '+1 test', organization: '@org' });
  assert.strictEqual(r.ok, true);
  const raw = env.sheets.Leads.rows[env.sheets.Leads.rows.length - 1];
  const head = env.sheets.Leads.rows[0];
  assert.ok(raw[head.indexOf('name')].startsWith("'="));
  assert.ok(raw[head.indexOf('notes')].startsWith("'+"));
  assert.ok(raw[head.indexOf('organization')].startsWith("'@"));
  const mail = env.mails.find(m => m.to === 'owner@example.com' && /HYPERLINK/.test(m.htmlBody));
  assert.ok(mail.htmlBody.includes('=HYPERLINK(&quot;http://evil&quot;'), '메일 본문 HTML 이스케이프');
  assert.ok(!mail.htmlBody.includes('<a href="http://evil'));
});

test('#7 .re.kr · 광고 미동의 → 연구기관, next_send_at·reconfirm_due 빈칸', () => {
  const r = env.post({ ...base, email: 'res@kist.re.kr', organization: 'OO연구원', org_type: 'research', consent_marketing: false });
  assert.strictEqual(r.ok, true);
  const lead = env.leads().find(l => l.email === 'res@kist.re.kr');
  assert.strictEqual(lead.email_domain_type, '연구기관');
  assert.strictEqual(lead.segment, 'research');
  assert.strictEqual(lead.next_send_at, '');
  assert.strictEqual(lead.reconfirm_due, '');
  assert.strictEqual(lead.consent_marketing, false);
});

test('#8 폼 인코딩 전송 → JSON과 동일하게 접수', () => {
  const r = env.postForm({ ...base, email: 'form@y.ac.kr', consent_privacy: 'on', consent_marketing: 'on' });
  assert.strictEqual(r.ok, true);
  const lead = env.leads().find(l => l.email === 'form@y.ac.kr');
  assert.strictEqual(lead.consent_marketing, true);
});

// 안내 메일 스케줄러: 최초 신청(12/9 수 10:30) D+3 = 12/12(토) 10:30
test('#9 D+3 도래, 토요일 11시 → 발송 없음', () => {
  env.clearMails();
  env.setKst('2026-12-12T11:00');
  env.ctx.nurtureRun();
  assert.strictEqual(env.mails.length, 0);
});

test('#10 D+3 도래, 평일 22시 → 발송 없음', () => {
  env.setKst('2026-12-14T22:00');
  env.ctx.nurtureRun();
  assert.strictEqual(env.mails.length, 0);
});

test('#11 D+3 도래, 평일 10시 → 선택 동의자에게만 1통, (광고) 제목·법정 하단 문구', () => {
  env.setKst('2026-12-14T10:00');
  env.ctx.nurtureRun();
  const kim = env.mails.filter(m => m.to === 'prof.kim@oouniv.ac.kr');
  assert.strictEqual(kim.length, 1);
  assert.ok(kim[0].subject.startsWith('(광고)'));
  assert.match(kim[0].htmlBody, /전송자: 굿라이프맨\(GoodLifeMan\) · 대표 박정균 · 010-8642-5432/);
  assert.match(kim[0].htmlBody, /2026년 12월 9일 굿라이프맨 홈페이지에서 광고성 정보 수신에 동의/);
  assert.match(kim[0].htmlBody, /\[수신거부\]/);
  assert.match(kim[0].htmlBody, /\[unsubscribe\]/);
  assert.match(kim[0].htmlBody, /unsubscribe\.html\?t=[0-9a-f-]{36}/);
  assert.ok(!env.mails.some(m => m.to === 'res@kist.re.kr'), '광고 미동의자는 제외');
  const lead = env.leads().find(l => l.email === 'prof.kim@oouniv.ac.kr');
  assert.strictEqual(lead.nurture_step, 1);
  assert.strictEqual(lead.status, 'nurturing');
  assert.strictEqual(lead.next_send_at.getTime() - lead.received_at.getTime(), 7 * 86400000, '다음 발송일은 접수일 기준 D+7');
});

test('#12 같은 시간에 스케줄러 재실행 → 같은 단계 재발송 없음', () => {
  const before = env.mails.length;
  env.ctx.nurtureRun();
  assert.strictEqual(env.mails.length, before);
});

let kimToken;
test('#13 수신거부: GET으로는 처리되지 않음(확인 버튼 POST 필요)', () => {
  kimToken = env.leads().find(l => l.email === 'prof.kim@oouniv.ac.kr').unsub_token;
  const r = env.get({ action: 'unsubscribe', t: kimToken });
  assert.strictEqual(r.service, 'goodlifeman-leads');
  assert.strictEqual(env.leads().find(l => l.email === 'prof.kim@oouniv.ac.kr').status, 'nurturing');
});

test('#14 확인 버튼 → unsubscribed, 광고 동의 FALSE, ConsentLog 1행, 처리 결과 메일', () => {
  env.clearMails();
  const before = env.consent().length;
  const r = env.post({ action: 'unsubscribe', token: kimToken });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.code, 'done');
  const lead = env.leads().find(l => l.email === 'prof.kim@oouniv.ac.kr');
  assert.strictEqual(lead.status, 'unsubscribed');
  assert.strictEqual(lead.consent_marketing, false);
  assert.strictEqual(lead.next_send_at, '');
  assert.ok(isDate(lead.unsubscribed_at));
  const log = env.consent();
  assert.strictEqual(log.length, before + 1);
  assert.deepStrictEqual([log.at(-1).consent_type, log.at(-1).value, log.at(-1).source], ['marketing', 'N', 'unsubscribe_page']);
  assert.strictEqual(env.mails.length, 1);
  assert.match(env.mails[0].subject, /수신거부 처리 결과/);
  assert.ok(!env.mails[0].subject.includes('(광고)'));
});

test('#15 같은 토큰 재클릭 → 이미 처리 / 없는 토큰 → 찾을 수 없음, 중복 기록 없음', () => {
  const before = env.consent().length;
  assert.strictEqual(env.post({ action: 'unsubscribe', token: kimToken }).code, 'already');
  assert.strictEqual(env.post({ action: 'unsubscribe', token: '00000000-0000-4000-8000-000000000000' }).code, 'not_found');
  assert.strictEqual(env.post({ action: 'unsubscribe', token: '<script>' }).code, 'not_found');
  assert.strictEqual(env.consent().length, before);
});

test('#16 수신거부 후 D+7 도래 → 발송 없음', () => {
  env.clearMails();
  env.setKst('2026-12-16T10:00');
  env.ctx.nurtureRun();
  assert.ok(!env.mails.some(m => m.to === 'prof.kim@oouniv.ac.kr'));
});

test('#17 조회 기능 틀린 토큰 → unauthorized', () => {
  assert.strictEqual(env.get({ action: 'leads', token: 'wrong', days: '30' }).error, 'unauthorized');
  assert.strictEqual(env.get({ action: 'leads' }).error, 'unauthorized');
});

test('#18 조회 기능 맞는 토큰 → 최근 리드 목록, 이메일 원문 미포함', () => {
  const r = env.get({ action: 'leads', token: 'a'.repeat(40), days: '30' });
  assert.strictEqual(r.ok, true);
  assert.ok(r.count >= 4);
  assert.ok(r.items.every(i => !('email' in i)));
  assert.ok(!/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(JSON.stringify(r)), '응답 어디에도 이메일 주소 없음');
  assert.ok(r.items[0].segment);
});

test('#19 선택 동의 후 23개월, 10시 → 수신동의 확인 메일((광고) 없음), 다음 확인 +24개월', () => {
  const env2 = freshEnv();
  env2.post({ ...base, email: 'keep@z.ac.kr' });
  const first = env2.leads()[0];
  assert.strictEqual(first.reconfirm_due.getTime(), D(env2, '2028-11-09T10:30').getTime());
  env2.clearMails();
  env2.setKst('2028-11-08T10:00');
  env2.ctx.reconfirmRun();
  assert.strictEqual(env2.mails.length, 0, '예정일 전에는 발송 없음');
  env2.setKst('2028-11-09T10:31');
  env2.ctx.reconfirmRun();
  assert.strictEqual(env2.mails.length, 1);
  assert.match(env2.mails[0].subject, /수신동의 여부 확인/);
  assert.ok(!env2.mails[0].subject.includes('(광고)'));
  assert.match(env2.mails[0].htmlBody, /2026년 12월 9일/);
  assert.match(env2.mails[0].htmlBody, /아무 조치도 하지 않으셔도/);
  assert.match(env2.mails[0].htmlBody, /unsubscribe\.html\?t=/);
  assert.strictEqual(env2.leads()[0].reconfirm_due.getTime(), D(env2, '2030-11-09T10:30').getTime());
  env2.ctx.reconfirmRun();
  assert.strictEqual(env2.mails.length, 1, '같은 날 재실행 시 재발송 없음');
});

test('#20 08시 일일 요약 → 지난 24시간 신규만 점수순 1통, 0건이면 미발송', () => {
  const env3 = freshEnv();
  env3.post({ ...base, email: 'low@gmail.com', notes: '', interest: '강의안 자동화', utm_source: '', consent_marketing: false, org_type: 'other', organization: '개인' });
  env3.post({ ...base, email: 'high@q.ac.kr' });
  env3.clearMails();
  env3.setKst('2026-12-10T08:00');
  env3.ctx.dailySummary();
  assert.strictEqual(env3.mails.length, 1);
  const html = env3.mails[0].htmlBody;
  assert.ok(html.indexOf('일반대학(1차)') < html.indexOf('기타'), '점수 높은 순');
  assert.match(env3.mails[0].subject, /신규 2건/);
  env3.clearMails();
  env3.setKst('2026-12-11T08:00');
  env3.ctx.dailySummary();
  assert.strictEqual(env3.mails.length, 0);
});

test('#22 Gmail 한도 소진 상태 신청 → 시트 저장 성공, 알림 실패는 기록만, 안내 메일 미룸', () => {
  const env4 = freshEnv(false);
  env4.state.quota = 0;
  const r = env4.post({ ...base, email: 'quota@w.ac.kr' });
  assert.strictEqual(r.ok, true);
  assert.match(r.message, /담당자가 확인 후/);
  assert.strictEqual(env4.leads().length, 1);
  assert.ok(env4.errorLog().length >= 2, '알림 실패 오류 기록');
  env4.setKst('2026-12-14T10:00');
  env4.state.quota = 5;
  env4.ctx.nurtureRun();
  assert.strictEqual(env4.mails.length, 0, '남은 한도 5 이하면 안내 메일 중단');
  assert.strictEqual(env4.leads()[0].nurture_step, 0);
  env4.state.quota = 50;
  env4.ctx.nurtureRun();
  assert.strictEqual(env4.leads()[0].nurture_step, 1, '한도 회복 후 발송');
});

/* ───── 1차 타깃 분류 ───── */
test('T1 전문대 선택 + gmail → college(1차), 안내 메일 예약, 1차 가점', () => {
  const e = freshEnv(false);
  e.post({ ...base, email: 'jprof@gmail.com', organization: '영진전문대학교 컴퓨터정보계열', org_type: 'college' });
  const l = e.leads()[0];
  assert.strictEqual(l.segment, 'college');
  assert.strictEqual(l.status, 'new');
  assert.ok(isDate(l.next_send_at));
  assert.match(e.mails.find(m => m.to === 'owner@example.com').subject, /전문대학\(1차\)/);
});

test('T2 상위30 도메인(snu.ac.kr) → top30 대기, 광고 동의해도 안내 메일 보류, 2년 확인일은 설정', () => {
  const e = freshEnv(false);
  e.post({ ...base, email: 'p@snu.ac.kr', organization: 'OO대학교', org_type: 'univ' });
  const l = e.leads()[0];
  assert.strictEqual(l.segment, 'top30');
  assert.strictEqual(l.status, 'waitlist');
  assert.strictEqual(l.next_send_at, '');
  assert.ok(isDate(l.reconfirm_due));
  assert.ok(e.mails.some(m => m.to === 'p@snu.ac.kr'), '요청한 가이드는 발송');
  e.setKst('2026-12-14T10:00');
  e.clearMails();
  e.ctx.nurtureRun();
  assert.strictEqual(e.mails.length, 0);
});

test('T3 상위30 판정: 하위 도메인·소속명 시작 일치', () => {
  const e = freshEnv(false);
  const cases = [
    ['a@mail.hanyang.ac.kr', '한양대학교 ERICA', 'univ'],
    ['b@gmail.com', '연세대학교 의과대학', 'univ'],
    ['c@naver.com', '국립 부산대학교 기계공학부', 'univ'],
    ['d@gmail.com', 'KAIST 전산학부', 'research'],
    ['e@skku.edu', '성균관대', 'univ'],
    ['f@gmail.com', '포항공대', 'univ'],
  ];
  cases.forEach(([email, organization, org_type], i) => {
    e.setKst('2026-12-09T1' + i + ':00');
    e.post({ ...base, email, organization, org_type });
  });
  const segs = e.leads().map(l => l.organization + '→' + l.segment);
  assert.ok(e.leads().every(l => l.segment === 'top30'), segs.join(', '));
});

test('T4 이름이 비슷한 1차 대상 대학은 상위30으로 오판하지 않음', () => {
  const e = freshEnv(false);
  const cases = [
    ['동부산대학교', 'college'], ['대구가톨릭대학교', 'univ'], ['한양여자대학교', 'college'],
    ['인하공업전문대학', 'college'], ['경희사이버대학교', 'univ'], ['부산가톨릭대학교', 'univ'],
    ['전남과학대학교', 'college'], ['충남도립대학교', 'college'], ['아주자동차대학교', 'college'],
    ['서울과학기술대학교', 'univ'], ['고려사이버대학교', 'univ'], ['가톨릭관동대학교', 'univ'],
    ['경북전문대학교', 'college'], ['중앙승가대학교', 'univ'],
  ];
  cases.forEach(([organization, org_type], i) => {
    e.clock.now += 20 * 60000;
    e.post({ ...base, email: 'x' + i + '@gmail.com', organization, org_type });
  });
  const wrong = e.leads().filter(l => l.segment === 'top30').map(l => l.organization);
  assert.deepStrictEqual(wrong, []);
  const expect = Object.fromEntries(cases.map(([o, t]) => [o, t]));
  e.leads().forEach(l => assert.strictEqual(l.segment, expect[l.organization], l.organization));
});

test('T5 기관 유형 미입력(예전 폼) → 소속·도메인으로 추정', () => {
  const e = freshEnv(false);
  const mk = (email, organization) => { e.clock.now += 20 * 60000; e.post({ ...base, email, organization, org_type: '' }); };
  mk('a@ex.ac.kr', '명지전문대학 OO과');
  mk('b@hoseo.ac.kr', '호서대학교');
  mk('c@kier.re.kr', '한국에너지기술연구원');
  mk('d@korea.ac.kr', '고려대학교');
  mk('e@gmail.com', '프리랜서');
  assert.deepStrictEqual(e.leads().map(l => l.segment), ['college', 'univ', 'research', 'top30', 'other']);
});

test('T6 2차 대상 시작(releaseHeldLeads_) → 대기 해제, 광고 동의자만 오늘 기준 D+3 예약', () => {
  const e = freshEnv(false);
  e.post({ ...base, email: 'p1@snu.ac.kr' });
  e.clock.now += 20 * 60000;
  e.post({ ...base, email: 'p2@yonsei.ac.kr', consent_marketing: false });
  e.setKst('2027-03-02T09:30');
  const n = e.ctx.releaseHeldLeads_();
  assert.strictEqual(n.released, 2);
  assert.strictEqual(n.scheduled, 1);
  const [a, b] = e.leads();
  assert.strictEqual(a.status, 'new');
  assert.strictEqual(a.next_send_at.getTime(), D(e, '2027-03-05T09:30').getTime());
  assert.strictEqual(b.next_send_at, '');
  assert.strictEqual(e.props.HOLD_SEGMENTS, '');
  e.post({ ...base, email: 'p3@korea.ac.kr' });
  assert.strictEqual(e.leads()[2].status, 'new', '해제 후 신규 신청은 바로 안내 대상');
});

test('T7 리드 점수: 최대 100점 제한, 1차 타깃 가점', () => {
  const e = freshEnv(false);
  e.post(base);
  assert.strictEqual(e.leads()[0].score, 100);
  e.clock.now += 20 * 60000;
  e.post({ ...base, email: 'g@gmail.com', notes: '', interest: '강의안 자동화', consent_marketing: false, utm_source: '', org_type: 'college', organization: 'OO대학' });
  assert.strictEqual(e.leads()[1].score, 10);
});

test('T8 잠금 대기 초과 → 일시 오류 응답, 저장 없음', () => {
  const e = freshEnv(false);
  e.state.lockFail = true;
  const r = e.post(base);
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /일시적인 서버 오류/);
  assert.strictEqual(e.leads().length, 0);
});

test('T9 상담 중(consulting) 리드가 수신거부 → 영업 상태 유지, 광고 동의만 철회', () => {
  const e = freshEnv(false);
  e.post(base);
  const head = e.sheets.Leads.rows[0];
  e.sheets.Leads.rows[1][head.indexOf('status')] = 'consulting';
  const r = e.post({ action: 'unsubscribe', token: e.leads()[0].unsub_token });
  assert.strictEqual(r.code, 'done');
  assert.strictEqual(e.leads()[0].status, 'consulting');
  assert.strictEqual(e.leads()[0].consent_marketing, false);
});

test('T10 안내 메일 3회 후 종료, 말일 보정(1/31 + 23개월)', () => {
  const e = freshEnv(false);
  e.setKst('2027-01-31T10:00');
  e.post({ ...base, email: 'n@v.ac.kr', organization: 'OO대학교' });
  assert.strictEqual(e.leads()[0].reconfirm_due.getTime(), D(e, '2028-12-31T10:00').getTime());
  e.setKst('2029-02-01T10:00'); // 충분히 뒤: 하루 1통씩만
  for (let i = 0; i < 5; i++) { e.ctx.nurtureRun(); e.clock.now += 3600000; }
  const n = e.mails.filter(m => m.to === 'n@v.ac.kr' && m.subject.startsWith('(광고)'));
  assert.strictEqual(n.length, 3);
  assert.deepStrictEqual(n.map(m => m.subject.slice(0, 12)), [
    '(광고) 교수님 업무에', '(광고) 무료 온라인 ', '(광고) 일회성 구축 ']);
  assert.strictEqual(e.leads()[0].nurture_step, 3);
  assert.strictEqual(e.leads()[0].next_send_at, '');
});

test('T11 setup → 시트 3개·트리거 3개(08시·매시간·10시)·기본 속성', () => {
  const e = createEnv();
  e.ctx.setup();
  assert.deepStrictEqual(Object.keys(e.sheets).sort(), ['ConsentLog', 'ErrorLog', 'Leads']);
  assert.deepStrictEqual(e.triggers.map(t => t.getHandlerFunction() + ' ' + t.spec.join(',')), [
    'dailySummary atHour:8,everyDays:1,tz:Asia/Seoul',
    'nurtureRun everyHours:1',
    'reconfirmRun atHour:10,everyDays:1,tz:Asia/Seoul',
  ]);
  e.ctx.setup();
  assert.strictEqual(e.triggers.length, 3, '재실행해도 트리거 중복 없음');
  assert.strictEqual(e.props.HOLD_SEGMENTS, 'top30');
  assert.strictEqual(e.props.OWNER_EMAIL, 'owner@example.com');
  assert.strictEqual(e.props.SHEET_ID, 'SHEET-1');
});

test('T12 상태 확인 GET → ok', () => {
  const e = freshEnv(false);
  assert.strictEqual(e.get({}).ok, true);
});

/* ───── 결과 ───── */
let fail = 0;
for (const [ok, name, msg] of results) {
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n     → ' + msg));
  if (!ok) fail++;
}
console.log(`\n${results.length - fail}/${results.length} 통과`);
process.exit(fail ? 1 : 0);
