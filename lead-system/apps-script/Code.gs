/**
 * 굿라이프맨 교수 리드 접수 백엔드 (Google Apps Script 웹앱)
 *
 * 기획서 「교수·국책연구원 대상 리드 확보 자동화 시스템 구축 기획서 v1.0」 5장 로직 구현
 *  + 1차 타깃 분류: 전문대학 전체 · 일반대학(상위 30개 대학 제외) → 즉시 안내
 *                   상위 30개 대학 → 2차 대기(waitlist, 안내 메일 보류)
 *
 * 설치 방법: lead-system/README.md 참고
 * 비밀값(운영자 주소·가이드 링크·조회 토큰·텔레그램 토큰)은 코드에 쓰지 말고
 * 프로젝트 설정 → 스크립트 속성에만 넣습니다.
 *
 * 함수 이름 규칙: 이름이 _ 로 끝나는 함수는 내부용(비공개)입니다.
 */

/* ───────────────────────── 설정 ───────────────────────── */

var CONFIG = {
  CONSENT_TEXT_VERSION: 'v2026-12-08',      // 동의 문구를 바꾸면 이 값도 바꿉니다
  SENDER_NAME: '굿라이프맨(GoodLifeMan)',
  SENDER_REP: '대표 박정균',
  SENDER_PHONE: '010-8642-5432',
  SITE_BASE_URL: 'https://pjk8205088-hub.github.io/goodlifeman-ad-page/',
  UNSUBSCRIBE_PAGE: 'unsubscribe.html',
  NURTURE_OFFSET_DAYS: [3, 7, 14],           // 접수(동의)일 기준 D+3 · D+7 · D+14
  DUP_WINDOW_MIN: 10,                        // 같은 이메일 재접수 차단 시간(분)
  QUOTA_RESERVE: 5,                          // 남은 발송 한도가 이 값 이하이면 안내 메일 중단
  BUSINESS_START_HOUR: 9,                    // 안내 메일 발송: 평일 09:00 ~ 17:59 (한국시간)
  BUSINESS_END_HOUR: 18,
  RECONFIRM_FIRST_MONTHS: 23,                // 최초 동의 후 23개월에 수신동의 확인
  RECONFIRM_EVERY_MONTHS: 24,                // 이후 24개월마다
  LOCK_WAIT_MS: 20000,
  PHASE1_SEGMENTS: ['college', 'univ'],      // 1차 타깃(리드 점수 +10)
  DEFAULT_HOLD_SEGMENTS: 'top30'             // 안내 메일 보류 세그먼트(스크립트 속성 HOLD_SEGMENTS로 변경)
};

var SHEET_LEADS = 'Leads';
var SHEET_CONSENT = 'ConsentLog';
var SHEET_ERRORS = 'ErrorLog';

var LEAD_COLS = [
  'lead_id', 'received_at', 'name', 'organization', 'org_type', 'email',
  'email_domain_type', 'segment', 'interest', 'notes',
  'consent_privacy', 'consent_marketing', 'consent_text_version', 'consent_at',
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'source_url', 'page',
  'status', 'unsub_token', 'unsubscribed_at',
  'nurture_step', 'nurture_base_at', 'last_sent_at', 'next_send_at',
  'reconfirm_due', 'score'
];
var CONSENT_COLS = ['logged_at', 'lead_id', 'email', 'consent_type', 'value', 'text_version', 'source'];
var ERROR_COLS = ['logged_at', 'where', 'message'];

// 시트가 숫자·날짜로 자동 변환하지 않도록 텍스트 서식을 거는 열
var TEXT_COLS = ['lead_id', 'name', 'organization', 'org_type', 'email', 'email_domain_type', 'segment',
  'interest', 'notes', 'consent_text_version', 'utm_source', 'utm_medium', 'utm_campaign',
  'utm_content', 'source_url', 'page', 'status', 'unsub_token'];

var SEGMENT_LABEL = {
  college: '전문대학(1차)',
  univ: '일반대학(1차)',
  top30: '상위30 대학(2차 대기)',
  research: '연구기관',
  other: '기타'
};

var ORG_TYPE_LABEL = { college: '전문대학', univ: '4년제 대학교', research: '연구기관', other: '기타' };

/**
 * 상위 30개 대학(1차 제외 대상) — 운영 기준에 맞게 자유롭게 수정하세요.
 * 판정: ① 이메일 도메인이 domains 중 하나(또는 그 하위 도메인)이거나
 *       ② 소속 입력값(공백 제거)이 names 중 하나로 "시작"하면 상위 30으로 봅니다.
 *       (시작 비교라서 '동부산대'·'대구가톨릭대'·'한양여자대' 등은 걸리지 않습니다)
 */
var TOP30 = [
  { names: ['서울대', 'snu', 'seoulnationaluniv'], domains: ['snu.ac.kr'] },
  { names: ['kaist', '카이스트', '한국과학기술원'], domains: ['kaist.ac.kr', 'kaist.edu'] },
  { names: ['연세대', 'yonsei'], domains: ['yonsei.ac.kr'] },
  { names: ['고려대', 'koreauniv'], domains: ['korea.ac.kr', 'korea.edu'] },
  { names: ['postech', '포스텍', '포항공대', '포항공과대'], domains: ['postech.ac.kr', 'postech.edu'] },
  { names: ['성균관대', 'skku', 'sungkyunkwan'], domains: ['skku.edu', 'skku.ac.kr'] },
  { names: ['한양대'], domains: ['hanyang.ac.kr'] },
  { names: ['unist', '유니스트', '울산과학기술원'], domains: ['unist.ac.kr'] },
  { names: ['경희대'], domains: ['khu.ac.kr'] },
  { names: ['이화여대', '이화여자대', 'ewha'], domains: ['ewha.ac.kr'] },
  { names: ['중앙대'], domains: ['cau.ac.kr'] },
  { names: ['서강대', 'sogang'], domains: ['sogang.ac.kr'] },
  { names: ['gist', '지스트', '광주과학기술원'], domains: ['gist.ac.kr'] },
  { names: ['dgist', '디지스트', '대구경북과학기술원'], domains: ['dgist.ac.kr'] },
  { names: ['한국외대', '한국외국어대'], domains: ['hufs.ac.kr'] },
  { names: ['서울시립대'], domains: ['uos.ac.kr'] },
  { names: ['건국대'], domains: ['konkuk.ac.kr'] },
  { names: ['동국대'], domains: ['dongguk.edu', 'dongguk.ac.kr'] },
  { names: ['경북대'], domains: ['knu.ac.kr'] },
  { names: ['부산대'], domains: ['pusan.ac.kr'] },
  { names: ['인하대'], domains: ['inha.ac.kr', 'inha.edu'] },
  { names: ['아주대'], domains: ['ajou.ac.kr'] },
  { names: ['전남대'], domains: ['jnu.ac.kr'] },
  { names: ['세종대'], domains: ['sejong.ac.kr'] },
  { names: ['숙명여대', '숙명여자대'], domains: ['sookmyung.ac.kr', 'sm.ac.kr'] },
  { names: ['국민대'], domains: ['kookmin.ac.kr'] },
  { names: ['충남대'], domains: ['cnu.ac.kr'] },
  { names: ['홍익대'], domains: ['hongik.ac.kr'] },
  { names: ['가톨릭대'], domains: ['catholic.ac.kr'] },
  { names: ['전북대'], domains: ['jbnu.ac.kr', 'chonbuk.ac.kr'] }
];

var EMAIL_RE = /^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/;
var MSG_OK_SENT = '신청이 접수되었습니다. 입력하신 이메일로 도입 가이드를 보내드렸습니다.';
var MSG_OK_PENDING = '신청이 접수되었습니다. 도입 가이드는 담당자가 확인 후 이메일로 보내드리겠습니다.';
var MSG_OK_GENERIC = '신청이 접수되었습니다.';
var MSG_DUP = '이미 접수되었습니다. 입력하신 이메일함(스팸함 포함)을 확인해 주세요.';
var MSG_SERVER = '일시적인 서버 오류입니다.';

/* ───────────────────────── 웹앱 진입점 ───────────────────────── */

/** 랜딩페이지 신청 · 수신거부 확정 (POST) */
function doPost(e) {
  var p = parseBody_(e);
  try {
    if (str_(p.action) === 'unsubscribe') {
      return json_(handleUnsubscribe_(p.token || p.t, 'unsubscribe_page'));
    }
    return json_(handleSubmit_(p));
  } catch (err) {
    logError_('doPost', err);
    return json_({ ok: false, error: MSG_SERVER });
  }
}

/** 상태 확인 · 리드 조회 API (GET) */
function doGet(e) {
  var p = (e && e.parameter) || {};
  try {
    if (p.action === 'leads') return json_(handleLeadsApi_(p));
    return json_({ ok: true, service: 'goodlifeman-leads', consent_text_version: CONFIG.CONSENT_TEXT_VERSION, time: new Date().toISOString() });
  } catch (err) {
    logError_('doGet', err);
    return json_({ ok: false, error: MSG_SERVER });
  }
}

/* ───────────────────────── 5.2 접수 처리 ───────────────────────── */

function handleSubmit_(p) {
  // ② 봇 차단: 숨김 칸에 값이 있으면 저장하지 않고 성공처럼 응답
  if (str_(p.website)) return { ok: true, message: MSG_OK_GENERIC };

  // ④ 정리 → ③ 검증 (정리한 값으로 검증해야 공백만 입력한 경우도 걸러집니다)
  var rawEmail = str_(p.email).trim();
  var d = {
    name: clean_(p.name, 60),
    organization: clean_(p.organization, 120),
    org_type: normOrgType_(p.org_type),
    email: clean_(rawEmail, 120).toLowerCase(),
    interest: clean_(p.interest, 120),
    notes: clean_(p.notes, 1000, true),
    consent_privacy: truthy_(p.consent_privacy),
    consent_marketing: truthy_(p.consent_marketing),
    utm_source: clean_(p.utm_source, 100),
    utm_medium: clean_(p.utm_medium, 100),
    utm_campaign: clean_(p.utm_campaign, 100),
    utm_content: clean_(p.utm_content, 100),
    source_url: clean_(p.source_url, 500),
    page: clean_(p.page, 60)
  };

  if (!d.name) return { ok: false, error: '성함/직함을 입력해 주세요.' };
  if (!d.organization) return { ok: false, error: '소속을 입력해 주세요.' };
  if (rawEmail.length > 120 || !EMAIL_RE.test(d.email)) return { ok: false, error: '이메일 형식을 확인해 주세요.' };
  if (!d.interest) return { ok: false, error: '관심 영역을 선택해 주세요.' };
  if (!d.consent_privacy) return { ok: false, error: '개인정보 수집·이용 동의(필수)가 필요합니다.' };

  // ⑥ 분류·점수
  var now = new Date();
  var domainType = domainType_(d.email);
  var segment = segmentOf_(d, domainType);
  var held = heldSegments_().indexOf(segment) >= 0;
  var startNurture = d.consent_marketing && !held;

  var lead = {
    lead_id: newLeadId_(now),
    received_at: now,
    name: d.name,
    organization: d.organization,
    org_type: d.org_type,
    email: d.email,
    email_domain_type: domainType,
    segment: segment,
    interest: d.interest,
    notes: d.notes,
    consent_privacy: true,
    consent_marketing: d.consent_marketing,
    consent_text_version: CONFIG.CONSENT_TEXT_VERSION,
    consent_at: now,
    utm_source: d.utm_source,
    utm_medium: d.utm_medium,
    utm_campaign: d.utm_campaign,
    utm_content: d.utm_content,
    source_url: d.source_url,
    page: d.page,
    status: held ? 'waitlist' : 'new',
    unsub_token: Utilities.getUuid(),
    unsubscribed_at: '',
    nurture_step: 0,
    nurture_base_at: startNurture ? now : '',
    last_sent_at: '',
    next_send_at: startNurture ? addDays_(now, CONFIG.NURTURE_OFFSET_DAYS[0]) : '',
    reconfirm_due: d.consent_marketing ? addMonths_(now, CONFIG.RECONFIRM_FIRST_MONTHS) : '',
    score: 0
  };
  lead.score = scoreOf_(lead);

  // ⑤ 중복 차단 + ⑦ 잠금 후 저장 (중복 확인도 잠금 안에서 해야 동시 제출이 안전합니다)
  var lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);
  try {
    var sh = sheet_(SHEET_LEADS, LEAD_COLS);
    if (isDuplicate_(sh, d.email, now)) return { ok: true, duplicate: true, message: MSG_DUP };
    appendObj_(sh, LEAD_COLS, lead);
    var consentSheet = sheet_(SHEET_CONSENT, CONSENT_COLS);
    appendObj_(consentSheet, CONSENT_COLS, consentRow_(lead, 'privacy', 'Y', 'landing_form'));
    appendObj_(consentSheet, CONSENT_COLS, consentRow_(lead, 'marketing', d.consent_marketing ? 'Y' : 'N', 'landing_form'));
  } finally {
    lock.releaseLock();
  }

  // ⑧~⑩ 알림: 저장이 끝난 뒤 각각 독립 실행 (실패해도 신청은 시트에 남습니다)
  attempt_('owner_alert', function () { sendOwnerAlert_(lead); });
  var guideSent = attempt_('guide_reply', function () { return sendGuideReply_(lead); }) === true;
  attempt_('telegram', function () { sendTelegram_(lead); });

  return { ok: true, message: guideSent ? MSG_OK_SENT : MSG_OK_PENDING };
}

function isDuplicate_(sh, email, now) {
  var data = sh.getDataRange().getValues();
  if (data.length < 2) return false;
  var idx = headerIndex_(data[0]);
  var cutoff = now.getTime() - CONFIG.DUP_WINDOW_MIN * 60 * 1000;
  for (var r = data.length - 1; r >= 1; r--) {
    var at = toDate_(data[r][idx.received_at]);
    if (!at || at.getTime() < cutoff) break;          // 시간순으로 쌓이므로 창을 벗어나면 중단
    if (cellText_(data[r][idx.email]) === email) return true;
  }
  return false;
}

/* ───────────────────────── 분류 · 점수 ───────────────────────── */

/** 5.3 이메일 도메인 유형 (.edu도 대학으로 봅니다: skku.edu, dongguk.edu 등) */
function domainType_(email) {
  var domain = email.split('@')[1] || '';
  if (/\.ac\.kr$/.test(domain) || /\.edu$/.test(domain)) return '대학';
  if (/\.re\.kr$/.test(domain)) return '연구기관';
  if (/\.go\.kr$/.test(domain) || /\.or\.kr$/.test(domain)) return '공공·기관';
  return '기타';
}

function normOrgType_(v) {
  v = str_(v).trim().toLowerCase();
  return ORG_TYPE_LABEL[v] ? v : '';
}

function normOrgName_(s) {
  return str_(s).toLowerCase()
    .replace(/[\s·.,()\[\]'"-]/g, '')
    .replace(/^(국립|사립|학교법인)/, '');
}

function isTop30_(email, organization) {
  var domain = (email.split('@')[1] || '').toLowerCase();
  var org = normOrgName_(organization);
  for (var i = 0; i < TOP30.length; i++) {
    var u = TOP30[i];
    for (var j = 0; j < u.domains.length; j++) {
      var dm = u.domains[j];
      if (domain === dm || (domain.length > dm.length && domain.slice(-(dm.length + 1)) === '.' + dm)) return true;
    }
    for (var k = 0; k < u.names.length; k++) {
      if (org && org.indexOf(normOrgName_(u.names[k])) === 0) return true;
    }
  }
  return false;
}

/** 세그먼트: top30(2차) → college/univ(1차) → research → other */
function segmentOf_(d, domainType) {
  var orgType = d.org_type;
  if (!orgType) {
    // 기관 유형을 받지 않는 예전 폼 대비 추정
    if (/전문대/.test(d.organization)) orgType = 'college';
    else if (domainType === '대학' || /대학/.test(d.organization)) orgType = 'univ';
    else if (domainType === '연구기관' || /연구원|연구소/.test(d.organization)) orgType = 'research';
    else orgType = 'other';
  }
  if (orgType === 'college' || orgType === 'univ') {
    return isTop30_(d.email, d.organization) ? 'top30' : orgType;
  }
  if (isTop30_(d.email, d.organization)) return 'top30';
  if (orgType === 'research' || domainType === '연구기관') return 'research';
  return 'other';
}

/** 5.4 리드 점수(최대 100) + 1차 타깃 가점 */
function scoreOf_(lead) {
  var s = 0;
  if (lead.email_domain_type === '대학' || lead.email_domain_type === '연구기관') s += 30;
  else if (lead.email_domain_type === '공공·기관') s += 15;
  if (/턴키|통합/.test(lead.interest)) s += 20;
  if (/예산|견적|도입|구축|연구비|과제비|사업비/.test(lead.notes)) s += 20;
  if (lead.notes.length > 20) s += 10;
  if (lead.consent_marketing) s += 10;
  if (lead.utm_source) s += 10;
  if (CONFIG.PHASE1_SEGMENTS.indexOf(lead.segment) >= 0) s += 10;
  return Math.min(100, s);
}

function heldSegments_() {
  var v = PropertiesService.getScriptProperties().getProperty('HOLD_SEGMENTS');
  if (v === null || v === undefined) v = CONFIG.DEFAULT_HOLD_SEGMENTS;
  return String(v).split(',').map(function (x) { return x.trim(); }).filter(String);
}

/* ───────────────────────── 5.5 메일 ───────────────────────── */

function ownerEmail_() {
  return prop_('OWNER_EMAIL') || Session.getEffectiveUser().getEmail();
}

/** ① 운영자 알림 — 답장 = 신청자에게 회신 */
function sendOwnerAlert_(lead) {
  var rows = [
    ['점수', lead.score + '점'],
    ['세그먼트', SEGMENT_LABEL[lead.segment] || lead.segment],
    ['성함/직함', lead.name],
    ['소속', lead.organization],
    ['기관 유형', ORG_TYPE_LABEL[lead.org_type] || '(미입력)'],
    ['이메일', lead.email + ' (' + lead.email_domain_type + ')'],
    ['관심 영역', lead.interest],
    ['메모', lead.notes || '-'],
    ['광고 수신 동의', lead.consent_marketing ? '동의' : '미동의'],
    ['유입 경로', [lead.utm_source, lead.utm_medium, lead.utm_campaign, lead.utm_content].filter(String).join(' / ') || '-'],
    ['신청 페이지', lead.source_url || '-'],
    ['접수 시각', fmt_(lead.received_at, 'yyyy-MM-dd HH:mm')],
    ['신청 번호', lead.lead_id]
  ];
  var html = '<p style="margin:0 0 12px">답장 버튼을 누르면 신청자(' + esc_(lead.email) + ')에게 바로 회신됩니다.</p>' +
    '<table cellpadding="6" style="border-collapse:collapse;font-size:14px">' +
    rows.map(function (r) {
      return '<tr><th align="left" style="background:#f1f5f9;border:1px solid #e2e8f0;white-space:nowrap">' + esc_(r[0]) +
        '</th><td style="border:1px solid #e2e8f0">' + esc_(r[1]) + '</td></tr>';
    }).join('') + '</table>';
  var text = rows.map(function (r) { return r[0] + ': ' + r[1]; }).join('\n');
  MailApp.sendEmail({
    to: ownerEmail_(),
    subject: '[신규 리드 ' + lead.score + '점·' + (SEGMENT_LABEL[lead.segment] || lead.segment) + '] ' + lead.organization + ' · ' + lead.name,
    body: text,
    htmlBody: layout_('신규 리드 접수', html, ''),
    replyTo: lead.email,
    name: '굿라이프맨 리드 알림'
  });
}

/** ② 신청자 자동 회신 — 요청한 자료 전달(광고 아님, 홍보 문구 없음, 1회) */
function sendGuideReply_(lead) {
  var guideUrl = prop_('GUIDE_URL');
  var body = '<p>' + esc_(lead.name) + '님, 안녕하세요. 굿라이프맨 박정균입니다.</p>' +
    '<p>홈페이지에서 요청하신 <b>AI 에이전트 도입 가이드</b>를 보내드립니다.</p>' +
    (guideUrl
      ? '<p style="margin:20px 0"><a href="' + esc_(guideUrl) + '" style="background:#0ea5e9;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:700">도입 가이드 열기</a></p>'
      : '<p>도입 가이드는 담당자가 1영업일 안에 이 메일 주소로 직접 보내드리겠습니다.</p>') +
    '<p style="color:#475569">신청 내용 · 관심 영역: ' + esc_(lead.interest) + ' · 소속: ' + esc_(lead.organization) + '</p>' +
    '<p>상담을 원하시면 이 메일에 답장하시거나 ' + CONFIG.SENDER_PHONE + '으로 연락 주세요.</p>';
  var foot = '이 메일은 ' + fmt_(lead.received_at, 'yyyy년 M월 d일') + ' 굿라이프맨 홈페이지 신청에 따라 1회 발송되었습니다.<br>' +
    senderLine_();
  var text = lead.name + '님, 홈페이지에서 요청하신 AI 에이전트 도입 가이드를 보내드립니다.\n' +
    (guideUrl ? '도입 가이드: ' + guideUrl : '도입 가이드는 담당자가 1영업일 안에 직접 보내드리겠습니다.') +
    '\n상담: 이 메일에 답장 또는 ' + CONFIG.SENDER_PHONE +
    '\n\n이 메일은 홈페이지 신청에 따라 1회 발송되었습니다.\n' + senderLine_(true);
  MailApp.sendEmail({
    to: lead.email,
    subject: '[굿라이프맨] 요청하신 AI 에이전트 도입 가이드입니다',
    body: text,
    htmlBody: layout_('요청하신 도입 가이드', body, foot),
    replyTo: ownerEmail_(),
    name: CONFIG.SENDER_NAME
  });
  return true;
}

/** ③ 안내 메일 3회 (광고) — 선택 동의자에게만 */
var NURTURE = [
  {
    key: 'd3',
    subject: '(광고) 교수님 업무에 맞춘 AI 에이전트, 이렇게 구축합니다',
    html: function (lead) {
      return '<p>' + esc_(lead.name) + '님, 굿라이프맨 박정균입니다.</p>' +
        '<p>도입 가이드에 이어, 실제 구축이 어떤 순서로 진행되는지 안내드립니다.</p>' +
        '<ol style="padding-left:18px;line-height:1.8">' +
        '<li><b>30분 비대면 업무 진단</b> — 반복되는 업무와 자주 쓰는 양식을 함께 확인합니다.</li>' +
        '<li><b>맞춤 설계안 · 견적</b> — 먼저 맡길 업무 1~2개와 범위를 정합니다.</li>' +
        '<li><b>설치 · 연동</b> — 교수님 PC·폴더·학과 양식에 맞춰 세팅합니다.</li>' +
        '<li><b>사용 안내 · 안정화</b> — 1:1 사용 안내 후 안정화 기간 동안 조정합니다.</li></ol>' +
        '<p style="background:#f1f5f9;padding:12px 14px;border-radius:8px">' + esc_(segmentExample_(lead.segment)) + '</p>' +
        '<p>진단 일정을 원하시면 이 메일에 가능한 시간을 답장으로 알려 주세요.</p>';
    }
  },
  {
    key: 'd7',
    subject: '(광고) 무료 온라인 설명회 · 1:1 데모 안내',
    html: function (lead) {
      var url = prop_('WEBINAR_URL');
      var info = prop_('WEBINAR_INFO');
      return '<p>' + esc_(lead.name) + '님, 굿라이프맨 박정균입니다.</p>' +
        (url
          ? '<p>교수님을 위한 <b>무료 온라인 설명회(60분)</b>에 초대합니다.' + (info ? '<br>' + esc_(info) : '') + '</p>' +
            '<p style="margin:20px 0"><a href="' + esc_(url) + '" style="background:#0ea5e9;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:700">설명회 신청하기</a></p>'
          : '') +
        '<p>설명회 일정이 맞지 않으시면 원하시는 시간에 <b>30분 1:1 온라인 데모</b>를 진행해 드립니다. ' +
        '이 메일에 가능한 요일·시간을 답장으로 알려 주세요.</p>' +
        '<p style="color:#475569">데모에서는 강의안·보고서·메일 정리 등 교수님이 고르신 업무 1개를 실제 화면으로 보여드립니다.</p>';
    }
  },
  {
    key: 'd14',
    subject: '(광고) 일회성 구축 견적 안내 — 스타터 · 프로 · 엔터프라이즈',
    html: function (lead) {
      return '<p>' + esc_(lead.name) + '님, 굿라이프맨 박정균입니다.</p>' +
        '<p>굿라이프맨은 월 의무 구독료 없이 <b>일회성 설치·구축 비용</b>으로 진행합니다.</p>' +
        '<ul style="padding-left:18px;line-height:1.8">' +
        '<li><b>스타터</b> — 교수 1인, 핵심 업무 에이전트 1~2종</li>' +
        '<li><b>프로</b> — 학과·연구실, 강의·보고서·메일 통합과 양식 템플릿 연동</li>' +
        '<li><b>엔터프라이즈</b> — 학과 공동·사업단·기관, 계정·권한 분리와 보안 요건 대응</li></ul>' +
        '<p>구축 후에는 사용하시는 AI 모델 API 실비만 직접 결제하시면 됩니다. 견적서·세금계산서 등 집행 서류도 준비해 드립니다. ' +
        '(예산 집행 가능 여부는 소속 기관·사업 규정을 확인해 주세요.)</p>' +
        '<p>업무 범위를 답장으로 알려 주시면 맞춤 견적을 보내드립니다.</p>';
    }
  }
];

function segmentExample_(segment) {
  if (segment === 'college') return '전문대학 교수님 예시: 주차별 강의안·실습 평가표, 현장실습·취업 지도 기록 정리, 사업 성과보고서 초안';
  if (segment === 'univ') return '일반대학 교수님 예시: 강의안·루브릭 보완, 논문 비교표, 재정지원사업·연구과제 보고서 초안';
  if (segment === 'research') return '연구기관 예시: 연차보고서·실적 정리, 내부 문서 보안형 검색';
  return '예시: 반복 메일 분류와 답장 초안, 자주 쓰는 양식 자동 채우기, 자료 요약';
}

function sendNurture_(lead, step) {
  var n = NURTURE[step];
  var foot = adFooter_(lead);
  MailApp.sendEmail({
    to: lead.email,
    subject: n.subject,                               // 제목 맨 앞 (광고)
    body: stripHtml_(n.html(lead)) + '\n\n' + stripHtml_(foot),
    htmlBody: layout_('', n.html(lead), foot),
    replyTo: ownerEmail_(),
    name: CONFIG.SENDER_NAME
  });
}

/** 광고 메일 법정 표기: 전송자 명칭·연락처, 수신 동의 일자, 수신거부 링크(한글·영문) */
function adFooter_(lead) {
  var link = unsubscribeUrl_(lead.unsub_token);
  return senderLine_() + '<br>' +
    '이 메일은 ' + fmt_(toDate_(lead.consent_at) || toDate_(lead.received_at), 'yyyy년 M월 d일') +
    ' 굿라이프맨 홈페이지에서 광고성 정보 수신에 동의하신 분께만 발송됩니다.<br>' +
    '더 이상 받지 않으시려면 <a href="' + esc_(link) + '">[수신거부]</a> / <a href="' + esc_(link) + '">[unsubscribe]</a>를 눌러 주세요. ' +
    '로그인·비용 없이 처리됩니다.';
}

/** ④ 수신거부 처리 결과 (광고 아님) */
function sendUnsubscribeResult_(lead, at) {
  var html = '<p>' + esc_(lead.name) + '님, ' + fmt_(at, 'yyyy년 M월 d일 HH:mm') + '에 광고성 정보 수신거부가 처리되었습니다.</p>' +
    '<p>앞으로 굿라이프맨의 안내(광고) 메일을 보내지 않습니다. 요청하신 상담·자료 관련 회신은 계속 받으실 수 있습니다.</p>';
  MailApp.sendEmail({
    to: lead.email,
    subject: '[굿라이프맨] 광고성 정보 수신거부 처리 결과 안내',
    body: stripHtml_(html) + '\n\n' + senderLine_(true),
    htmlBody: layout_('수신거부 처리 결과', html, senderLine_()),
    replyTo: ownerEmail_(),
    name: CONFIG.SENDER_NAME
  });
}

/** ⑤ 2년 수신동의 확인 (광고와 분리, 제목에 (광고) 없음) */
function sendReconfirm_(lead) {
  var link = unsubscribeUrl_(lead.unsub_token);
  var html = '<p>' + esc_(lead.name) + '님, 안녕하세요. ' + CONFIG.SENDER_NAME + '입니다.</p>' +
    '<p>' + esc_(fmt_(toDate_(lead.consent_at), 'yyyy년 M월 d일')) + ' 굿라이프맨 홈페이지에서 <b>광고성 정보(이메일) 수신에 동의</b>하신 사실을 법령에 따라 2년마다 확인해 드립니다.</p>' +
    '<ul style="padding-left:18px;line-height:1.8">' +
    '<li>전송자: ' + CONFIG.SENDER_NAME + '</li>' +
    '<li>최초 동의 일자: ' + esc_(fmt_(toDate_(lead.consent_at), 'yyyy년 M월 d일')) + '</li>' +
    '<li>수신을 계속 원하시면 <b>아무 조치도 하지 않으셔도 됩니다</b>.</li>' +
    '<li>철회를 원하시면 <a href="' + esc_(link) + '">[수신동의 철회]</a>를 눌러 주세요.</li></ul>';
  MailApp.sendEmail({
    to: lead.email,
    subject: '[굿라이프맨] 광고성 정보 수신동의 여부 확인 안내',
    body: stripHtml_(html) + '\n\n' + senderLine_(true),
    htmlBody: layout_('수신동의 여부 확인', html, senderLine_()),
    replyTo: ownerEmail_(),
    name: CONFIG.SENDER_NAME
  });
}

function senderLine_(plain) {
  var s = '전송자: ' + CONFIG.SENDER_NAME + ' · ' + CONFIG.SENDER_REP + ' · ' + CONFIG.SENDER_PHONE + ' · ' + ownerEmail_();
  return plain ? s : esc_(s);
}

function unsubscribeUrl_(token) {
  return CONFIG.SITE_BASE_URL + CONFIG.UNSUBSCRIBE_PAGE + '?t=' + encodeURIComponent(token);
}

function layout_(title, inner, footer) {
  return '<div style="font-family:Apple SD Gothic Neo,Malgun Gothic,sans-serif;max-width:620px;margin:0 auto;color:#0f172a;font-size:15px;line-height:1.7">' +
    (title ? '<h2 style="font-size:18px;margin:0 0 14px">' + esc_(title) + '</h2>' : '') + inner +
    (footer ? '<hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0 12px"><p style="font-size:12px;color:#64748b;line-height:1.6">' + footer + '</p>' : '') +
    '</div>';
}

/** 텔레그램 요약 알림 (봇 토큰·Chat ID가 있을 때만, 이메일 원문은 보내지 않음) */
function sendTelegram_(lead) {
  var token = prop_('TELEGRAM_BOT_TOKEN');
  var chat = prop_('TELEGRAM_CHAT_ID');
  if (!token || !chat) return;
  var text = '🎓 신규 리드 ' + lead.score + '점 [' + (SEGMENT_LABEL[lead.segment] || lead.segment) + ']\n' +
    lead.organization + ' · ' + lead.name + '\n관심: ' + lead.interest +
    '\n광고동의: ' + (lead.consent_marketing ? 'Y' : 'N') +
    (lead.utm_source ? '\n유입: ' + [lead.utm_source, lead.utm_campaign, lead.utm_content].filter(String).join(' / ') : '');
  UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/sendMessage', {
    method: 'post',
    payload: { chat_id: chat, text: text },
    muteHttpExceptions: true
  });
}

/* ───────────────────────── 5.6 안내 메일 스케줄러 (매시간) ───────────────────────── */

function nurtureRun() {
  var now = new Date();
  if (!isBusinessTime_(now)) return;
  var sh = sheet_(SHEET_LEADS, LEAD_COLS);
  var data = sh.getDataRange().getValues();
  if (data.length < 2) return;
  var idx = headerIndex_(data[0]);
  var held = heldSegments_();
  for (var r = 1; r < data.length; r++) {
    if (!nurtureDue_(rowObj_(data[r], idx), held, now)) continue;
    if (MailApp.getRemainingDailyQuota() <= CONFIG.QUOTA_RESERVE) break;   // 운영자 알림용 여유분 보호
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(CONFIG.LOCK_WAIT_MS)) break;
    try {
      var fresh = rowObj_(sh.getRange(r + 1, 1, 1, data[0].length).getValues()[0], idx);
      if (fresh.lead_id !== cellText_(data[r][idx.lead_id])) continue;   // 그 사이 행이 바뀐 경우
      if (!nurtureDue_(fresh, held, now)) continue;                          // 그 사이 수신거부한 경우
      var step = Number(fresh.nurture_step) || 0;
      sendNurture_(fresh, step);
      var base = toDate_(fresh.nurture_base_at) || toDate_(fresh.consent_at) || toDate_(fresh.received_at);
      var next = step + 1 < CONFIG.NURTURE_OFFSET_DAYS.length ? addDays_(base, CONFIG.NURTURE_OFFSET_DAYS[step + 1]) : '';
      setCells_(sh, r + 1, idx, {
        nurture_step: step + 1,
        last_sent_at: now,
        next_send_at: next,
        status: fresh.status === 'new' ? 'nurturing' : fresh.status
      });
    } catch (err) {
      logError_('nurtureRun ' + cellText_(data[r][idx.lead_id]), err);
    } finally {
      lock.releaseLock();
    }
  }
}

function nurtureDue_(o, held, now) {
  if (!truthy_(o.consent_marketing)) return false;
  if (o.status === 'unsubscribed' || toDate_(o.unsubscribed_at)) return false;
  if (held.indexOf(o.segment) >= 0) return false;
  if ((Number(o.nurture_step) || 0) >= CONFIG.NURTURE_OFFSET_DAYS.length) return false;
  var next = toDate_(o.next_send_at);
  return !!next && next.getTime() <= now.getTime();
}

function isBusinessTime_(d) {
  var k = kst_(d);
  return k.dow >= 1 && k.dow <= 5 && k.h >= CONFIG.BUSINESS_START_HOUR && k.h < CONFIG.BUSINESS_END_HOUR;
}

/* ───────────────────────── 5.7 수신거부 ───────────────────────── */

function handleUnsubscribe_(token, source) {
  token = str_(token).trim();
  var notFound = { ok: false, code: 'not_found', message: '해당 신청 정보를 찾을 수 없습니다. 이메일 답장이나 전화로 요청해 주시면 바로 처리해 드립니다.' };
  if (!/^[0-9a-f\-]{32,40}$/i.test(token)) return notFound;
  var lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);
  var lead, now = new Date();
  try {
    var sh = sheet_(SHEET_LEADS, LEAD_COLS);
    var data = sh.getDataRange().getValues();
    var idx = headerIndex_(data[0]);
    var r = -1;
    for (var i = 1; i < data.length; i++) {
      if (cellText_(data[i][idx.unsub_token]) === token) { r = i; break; }
    }
    if (r < 0) return notFound;
    lead = rowObj_(data[r], idx);
    if (toDate_(lead.unsubscribed_at)) return { ok: true, code: 'already', message: '이미 수신거부 처리되었습니다.' };
    var keepStatus = ['consulting', 'won', 'lost'].indexOf(lead.status) >= 0;   // 영업 진행 상태는 유지
    setCells_(sh, r + 1, idx, {
      status: keepStatus ? lead.status : 'unsubscribed',
      unsubscribed_at: now,
      consent_marketing: false,
      next_send_at: ''
    });
    appendObj_(sheet_(SHEET_CONSENT, CONSENT_COLS), CONSENT_COLS, consentRow_(lead, 'marketing', 'N', source || 'unsubscribe_page'));
  } finally {
    lock.releaseLock();
  }
  attempt_('unsubscribe_result', function () { sendUnsubscribeResult_(lead, now); });
  return { ok: true, code: 'done', message: '수신거부가 완료되었습니다. 앞으로 안내 메일을 보내지 않습니다.' };
}

/* ───────────────────────── 5.8 2년 수신동의 확인 (매일 10시) ───────────────────────── */

function reconfirmRun() {
  var now = new Date();
  var sh = sheet_(SHEET_LEADS, LEAD_COLS);
  var data = sh.getDataRange().getValues();
  if (data.length < 2) return;
  var idx = headerIndex_(data[0]);
  for (var r = 1; r < data.length; r++) {
    var o = rowObj_(data[r], idx);
    var due = toDate_(o.reconfirm_due);
    if (!truthy_(o.consent_marketing) || toDate_(o.unsubscribed_at) || !due || due.getTime() > now.getTime()) continue;
    if (MailApp.getRemainingDailyQuota() <= CONFIG.QUOTA_RESERVE) break;
    try {
      sendReconfirm_(o);
      // 기산점은 최초 동의일: 이번 확인 예정일 + 24개월 (보낸 날 기준이 아님)
      setCells_(sh, r + 1, idx, { reconfirm_due: addMonths_(due, CONFIG.RECONFIRM_EVERY_MONTHS) });
    } catch (err) {
      logError_('reconfirmRun ' + o.lead_id, err);
    }
  }
}

/* ───────────────────────── 5.9 일일 요약 (매일 08시) ───────────────────────── */

function dailySummary() {
  var now = new Date();
  var sh = sheet_(SHEET_LEADS, LEAD_COLS);
  var data = sh.getDataRange().getValues();
  if (data.length < 2) return;
  var idx = headerIndex_(data[0]);
  var since = now.getTime() - 24 * 3600 * 1000;
  var list = [];
  for (var r = 1; r < data.length; r++) {
    var o = rowObj_(data[r], idx);
    var at = toDate_(o.received_at);
    if (at && at.getTime() >= since) list.push(o);
  }
  if (!list.length) return;                        // 신규 0건이면 보내지 않음
  list.sort(function (a, b) { return (Number(b.score) || 0) - (Number(a.score) || 0); });
  var bySeg = {};
  list.forEach(function (o) { bySeg[o.segment] = (bySeg[o.segment] || 0) + 1; });
  var segLine = Object.keys(bySeg).map(function (k) { return (SEGMENT_LABEL[k] || k) + ' ' + bySeg[k] + '건'; }).join(' · ');
  var head = ['점수', '세그먼트', '소속', '성함', '관심 분야', '광고 동의'];
  var html = '<p>지난 24시간 신규 신청 <b>' + list.length + '건</b> (' + esc_(segLine) + ')</p>' +
    '<table cellpadding="6" style="border-collapse:collapse;font-size:13px"><tr>' +
    head.map(function (h) { return '<th style="background:#f1f5f9;border:1px solid #e2e8f0">' + h + '</th>'; }).join('') + '</tr>' +
    list.map(function (o) {
      return '<tr>' + [o.score, SEGMENT_LABEL[o.segment] || o.segment, o.organization, o.name, o.interest, truthy_(o.consent_marketing) ? 'Y' : 'N']
        .map(function (v) { return '<td style="border:1px solid #e2e8f0">' + esc_(v) + '</td>'; }).join('') + '</tr>';
    }).join('') + '</table><p style="color:#64748b">70점 이상 당일 회신 · 40~69점 2영업일 내 회신</p>';
  MailApp.sendEmail({
    to: ownerEmail_(),
    subject: '[리드 일일 요약] ' + fmt_(now, 'yyyy-MM-dd') + ' 신규 ' + list.length + '건',
    body: list.map(function (o) { return o.score + '점 | ' + (SEGMENT_LABEL[o.segment] || o.segment) + ' | ' + o.organization + ' ' + o.name; }).join('\n'),
    htmlBody: layout_('리드 일일 요약', html, ''),
    name: '굿라이프맨 리드 알림'
  });
}

/* ───────────────────────── 5.10 조회 API ───────────────────────── */

function handleLeadsApi_(p) {
  var expected = prop_('DASHBOARD_TOKEN');
  if (!expected || expected.length < 32 || !safeEqual_(str_(p.token), expected)) return { ok: false, error: 'unauthorized' };
  var days = Math.min(365, Math.max(1, parseInt(p.days, 10) || 30));
  var since = new Date().getTime() - days * 24 * 3600 * 1000;
  var sh = sheet_(SHEET_LEADS, LEAD_COLS);
  var data = sh.getDataRange().getValues();
  var idx = headerIndex_(data[0]);
  var items = [];
  for (var r = data.length - 1; r >= 1; r--) {
    var o = rowObj_(data[r], idx);
    var at = toDate_(o.received_at);
    if (!at || at.getTime() < since) continue;
    items.push({                                     // 이메일 원문은 반환하지 않음(유출 범위 최소화)
      lead_id: o.lead_id,
      received_at: at.toISOString(),
      name: o.name,
      organization: o.organization,
      email_domain_type: o.email_domain_type,
      segment: o.segment,
      interest: o.interest,
      score: Number(o.score) || 0,
      status: o.status,
      consent_marketing: truthy_(o.consent_marketing),
      utm_source: o.utm_source,
      utm_medium: o.utm_medium,
      utm_campaign: o.utm_campaign,
      utm_content: o.utm_content
    });
  }
  return { ok: true, days: days, count: items.length, items: items };
}

/* ───────────────────────── 운영자 메뉴 (구글 시트 상단) ───────────────────────── */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('굿라이프맨 리드')
    .addItem('① 초기 설정 (시트·트리거·기본값)', 'setup')
    .addItem('② 조회 토큰 새로 만들기', 'menuNewDashboardToken')
    .addItem('③ 테스트 신청 1건 보내기', 'sendTestLead')
    .addSeparator()
    .addItem('선택한 행: 수신거부 처리', 'menuUnsubscribeSelected')
    .addItem('선택한 행: 개인정보 파기(삭제)', 'menuDeleteSelected')
    .addSeparator()
    .addItem('2차 대상(상위 30개 대학) 안내 메일 시작', 'menuReleaseHeld')
    .addToUi();
}

/** 6장 5단계: 시트 2개(+오류 기록) 머리글, 시간 트리거 3개, 기본 속성 */
function setup() {
  var props = PropertiesService.getScriptProperties();
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (ss) props.setProperty('SHEET_ID', ss.getId());
  if (!props.getProperty('OWNER_EMAIL')) props.setProperty('OWNER_EMAIL', Session.getEffectiveUser().getEmail());
  if (props.getProperty('HOLD_SEGMENTS') === null) props.setProperty('HOLD_SEGMENTS', CONFIG.DEFAULT_HOLD_SEGMENTS);

  var leads = sheet_(SHEET_LEADS, LEAD_COLS);
  sheet_(SHEET_CONSENT, CONSENT_COLS);
  sheet_(SHEET_ERRORS, ERROR_COLS);
  TEXT_COLS.forEach(function (c) {
    leads.getRange(2, LEAD_COLS.indexOf(c) + 1, Math.max(1, leads.getMaxRows() - 1), 1).setNumberFormat('@');
  });

  var handlers = ['dailySummary', 'nurtureRun', 'reconfirmRun'];
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (handlers.indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('dailySummary').timeBased().atHour(8).everyDays(1).inTimezone('Asia/Seoul').create();
  ScriptApp.newTrigger('nurtureRun').timeBased().everyHours(1).create();
  ScriptApp.newTrigger('reconfirmRun').timeBased().atHour(10).everyDays(1).inTimezone('Asia/Seoul').create();
  alert_('초기 설정 완료: 시트(Leads·ConsentLog·ErrorLog), 시간 트리거 3개, 기본 속성을 준비했습니다.');
}

function menuNewDashboardToken() {
  var token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  PropertiesService.getScriptProperties().setProperty('DASHBOARD_TOKEN', token);
  alert_('새 조회 토큰(64자)을 저장했습니다. 에이전트 서버의 LEADS_API_TOKEN에 같은 값을 넣으세요.\n\n' + token);
}

/** 6장 8단계: 운영자 이메일로 가짜 신청 1건 */
function sendTestLead() {
  var res = handleSubmit_({
    name: '테스트 교수', organization: '테스트대학교 테스트학과', org_type: 'univ',
    email: ownerEmail_(), interest: '하루 일과 통합 AI 에이전트 일회성 턴키 구축',
    notes: '테스트 신청입니다. 예산·견적 문의 시나리오', consent_privacy: true, consent_marketing: true,
    utm_source: 'test', utm_medium: 'manual', utm_campaign: 'setup_check', page: 'apps-script', source_url: 'apps-script:sendTestLead'
  });
  alert_('테스트 신청 결과: ' + JSON.stringify(res));
}

/** 메일 답장·전화로 받은 수신거부를 같은 절차(상태 변경+ConsentLog+결과 통지)로 처리 */
function menuUnsubscribeSelected() {
  var row = selectedLeadRow_();
  if (!row) return;
  var res = handleUnsubscribe_(row.lead.unsub_token, 'manual_request');
  alert_(row.lead.email + ': ' + res.message);
}

/** 개인정보 파기: Leads 행 삭제, ConsentLog에는 입증용 이메일 기록만 남김 */
function menuDeleteSelected() {
  var row = selectedLeadRow_();
  if (!row) return;
  var ui = SpreadsheetApp.getUi();
  if (ui.alert('개인정보 파기', row.lead.email + ' 신청 행을 삭제합니다. 되돌릴 수 없습니다.', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  deleteLeadRow_(row.rowNumber);
  alert_('삭제했습니다.');
}

function menuReleaseHeld() {
  var ui = SpreadsheetApp.getUi();
  if (ui.alert('2차 대상 안내 시작', '상위 30개 대학(대기) 신청자 중 광고 동의자에게 오늘부터 D+3·D+7·D+14 안내 메일을 시작합니다.', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  var n = releaseHeldLeads_();
  alert_('대기 해제 ' + n.released + '명, 그중 안내 메일 예약 ' + n.scheduled + '명');
}

function releaseHeldLeads_() {
  var props = PropertiesService.getScriptProperties();
  props.setProperty('HOLD_SEGMENTS', heldSegments_().filter(function (s) { return s !== 'top30'; }).join(','));
  var now = new Date();
  var lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);
  var released = 0, scheduled = 0;
  try {
    var sh = sheet_(SHEET_LEADS, LEAD_COLS);
    var data = sh.getDataRange().getValues();
    var idx = headerIndex_(data[0]);
    for (var r = 1; r < data.length; r++) {
      var o = rowObj_(data[r], idx);
      if (o.status !== 'waitlist') continue;
      var patch = { status: 'new' };
      if (truthy_(o.consent_marketing) && !toDate_(o.unsubscribed_at) && (Number(o.nurture_step) || 0) === 0) {
        patch.nurture_base_at = now;
        patch.next_send_at = addDays_(now, CONFIG.NURTURE_OFFSET_DAYS[0]);
        scheduled++;
      }
      setCells_(sh, r + 1, idx, patch);
      released++;
    }
  } finally {
    lock.releaseLock();
  }
  return { released: released, scheduled: scheduled };
}

function deleteLeadRow_(rowNumber) {
  var lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);
  try {
    var sh = sheet_(SHEET_LEADS, LEAD_COLS);
    var head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    var lead = rowObj_(sh.getRange(rowNumber, 1, 1, head.length).getValues()[0], headerIndex_(head));
    appendObj_(sheet_(SHEET_CONSENT, CONSENT_COLS), CONSENT_COLS, consentRow_(lead, 'privacy', 'N', 'deleted_by_operator'));
    sh.deleteRow(rowNumber);
  } finally {
    lock.releaseLock();
  }
}

function selectedLeadRow_() {
  var sh = SpreadsheetApp.getActiveSheet();
  if (sh.getName() !== SHEET_LEADS) { alert_('Leads 시트에서 처리할 행을 선택한 뒤 실행하세요.'); return null; }
  var rowNumber = sh.getActiveRange().getRow();
  if (rowNumber < 2) { alert_('머리글이 아닌 신청 행을 선택하세요.'); return null; }
  var head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  return { rowNumber: rowNumber, lead: rowObj_(sh.getRange(rowNumber, 1, 1, head.length).getValues()[0], headerIndex_(head)) };
}

function alert_(msg) {
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { console.log(msg); }
}

/* ───────────────────────── 시트 도우미 ───────────────────────── */

function spreadsheet_() {
  var id = prop_('SHEET_ID');
  return id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
}

function sheet_(name, cols) {
  var ss = spreadsheet_();
  var sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.appendRow(cols);
    sh.setFrozenRows(1);
  }
  return sh;
}

function headerIndex_(head) {
  var idx = {};
  for (var i = 0; i < head.length; i++) idx[String(head[i])] = i;
  return idx;
}

function rowObj_(row, idx) {
  var o = {};
  Object.keys(idx).forEach(function (k) {
    var v = row[idx[k]];
    o[k] = (typeof v === 'string') ? cellText_(v) : v;
  });
  return o;
}

function appendObj_(sh, cols, obj) {
  sh.appendRow(cols.map(function (c) { return toCell_(obj[c]); }));
}

function setCells_(sh, rowNumber, idx, patch) {
  Object.keys(patch).forEach(function (k) {
    sh.getRange(rowNumber, idx[k] + 1).setValue(toCell_(patch[k]));
  });
}

function consentRow_(lead, type, value, source) {
  return {
    logged_at: new Date(), lead_id: lead.lead_id, email: lead.email,
    consent_type: type, value: value, text_version: lead.consent_text_version || CONFIG.CONSENT_TEXT_VERSION, source: source
  };
}

/** 시트 수식 주입 차단: =, +, -, @ 로 시작하는 문자열 앞에 ' 를 붙여 문자로 저장 */
function toCell_(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string' && /^[=+\-@]/.test(v)) return "'" + v;
  return v;
}

function cellText_(v) {
  v = str_(v);
  return v.charAt(0) === "'" ? v.slice(1) : v;
}

function logError_(where, err) {
  var msg = (err && (err.stack || err.message)) || String(err);
  console.error(where + ': ' + msg);
  try {
    appendObj_(sheet_(SHEET_ERRORS, ERROR_COLS), ERROR_COLS, { logged_at: new Date(), where: where, message: String(msg).slice(0, 1000) });
  } catch (e) { /* 오류 기록 실패는 무시 */ }
}

/** 독립 실행: 실패하면 오류만 기록하고 다음 단계로 */
function attempt_(where, fn) {
  try { return fn(); } catch (err) { logError_(where, err); return undefined; }
}

/* ───────────────────────── 값 도우미 ───────────────────────── */

function parseBody_(e) {
  var raw = e && e.postData && e.postData.contents;
  if (raw) {
    try {
      var o = JSON.parse(raw);
      if (o && typeof o === 'object') return o;
    } catch (err) { /* JSON이 아니면 폼 인코딩 값으로 읽음 */ }
  }
  return (e && e.parameter) || {};
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function prop_(k) {
  return PropertiesService.getScriptProperties().getProperty(k) || '';
}

function str_(v) {
  return v === null || v === undefined ? '' : String(v);
}

function truthy_(v) {
  if (v === true) return true;
  var s = str_(v).trim().toLowerCase();
  return s === 'true' || s === 'on' || s === 'y' || s === 'yes' || s === '1';
}

/** 제어문자 제거 · 앞뒤 공백 제거 · 최대 길이 (메모는 줄바꿈 허용) */
function clean_(v, max, keepNewlines) {
  var s = str_(v);
  s = keepNewlines ? s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '')
                   : s.replace(/[\u0000-\u001F\u007F]/g, ' ');
  s = s.trim();
  return s.length > max ? s.slice(0, max) : s;
}

function esc_(v) {
  return str_(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function stripHtml_(html) {
  return str_(html).replace(/<br\s*\/?>/g, '\n').replace(/<\/(p|li|h2|tr)>/g, '\n').replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n').trim();
}

function safeEqual_(a, b) {
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function toDate_(v) {
  if (!v) return null;
  if (Object.prototype.toString.call(v) === '[object Date]') return isNaN(v.getTime()) ? null : v;
  var d = new Date(v);
  return isNaN(d.getTime()) ? null : d;
}

/* ───────────────────────── 날짜 도우미 (한국시간 고정, 서머타임 없음) ───────────────────────── */

var KST_OFFSET_MS = 9 * 3600 * 1000;

function kst_(d) {
  var s = new Date(d.getTime() + KST_OFFSET_MS);
  return {
    y: s.getUTCFullYear(), M: s.getUTCMonth() + 1, d: s.getUTCDate(),
    h: s.getUTCHours(), m: s.getUTCMinutes(), s: s.getUTCSeconds(),
    dow: s.getUTCDay() === 0 ? 7 : s.getUTCDay()     // 1=월 … 7=일
  };
}

function fmt_(d, pattern) {
  if (!d) return '';
  var k = kst_(d);
  var p2 = function (n) { return (n < 10 ? '0' : '') + n; };
  return pattern.replace(/yyyy|yy|MM|M|dd|d|HH|H|mm|ss/g, function (t) {
    switch (t) {
      case 'yyyy': return String(k.y);
      case 'yy': return String(k.y).slice(2);
      case 'MM': return p2(k.M);
      case 'M': return String(k.M);
      case 'dd': return p2(k.d);
      case 'd': return String(k.d);
      case 'HH': return p2(k.h);
      case 'H': return String(k.h);
      case 'mm': return p2(k.m);
      case 'ss': return p2(k.s);
    }
    return t;
  });
}

function addDays_(d, n) {
  return new Date(d.getTime() + n * 24 * 3600 * 1000);
}

/** 월 더하기(말일 보정: 1월 31일 + 1개월 → 2월 28/29일) */
function addMonths_(d, n) {
  var s = new Date(d.getTime() + KST_OFFSET_MS);
  var y = s.getUTCFullYear(), m = s.getUTCMonth() + n;
  y += Math.floor(m / 12);
  m = ((m % 12) + 12) % 12;
  var last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  var day = Math.min(s.getUTCDate(), last);
  return new Date(Date.UTC(y, m, day, s.getUTCHours(), s.getUTCMinutes(), s.getUTCSeconds()) - KST_OFFSET_MS);
}

function newLeadId_(d) {
  return 'L' + fmt_(d, 'yyMMddHHmmss') + String(Math.floor(Math.random() * 1000) + 1000).slice(1);
}
