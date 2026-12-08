# 교수 리드 자동 접수 시스템 — 1차 타깃(전문대 전체 · 일반대 상위 30 제외)

기획서 「교수·국책연구원 대상 리드 확보 자동화 시스템 구축 기획서 v1.0」(2026-12-08) 3.1·5장·6장을 구현한 결과물입니다.
연락처는 **본인이 랜딩페이지에 직접 입력하고 동의한 것만** 받습니다. 홈페이지·논문·명부에서 이메일을 모으는 기능은 없습니다(기획서 2장·8.2).

## 1. 구성

| 파일 | 역할 |
|---|---|
| `campus-ai.html` | **1차 타깃 전용 랜딩페이지** (전문대학·일반대학 교수님). 광고·SNS 링크는 이 주소로 보냅니다 |
| `professor-ai.html`, `index.html` | 기존 페이지. 신청 폼만 교체(동의 분리·기관 유형·숨김 필드·새 접수 주소). 나머지 내용은 그대로 |
| `unsubscribe.html` | 수신거부 확인 페이지. 안내 메일 하단 링크가 여기로 옵니다 |
| `assets/lead-config.js` | **접수 주소(웹앱 /exec 주소)를 넣는 유일한 곳** |
| `assets/lead-form.js` | 세 페이지 공통 폼 스크립트(UTM 자동 기록, 봇 차단 칸, text/plain 전송) |
| `lead-system/apps-script/Code.gs` | 접수 백엔드(Google Apps Script) |
| `lead-system/apps-script/appsscript.json` | Apps Script 설정(시간대 Asia/Seoul, 웹앱 공개) |
| `lead-system/test/` | 모의 환경 시나리오 테스트(33개) + 브라우저 제출 테스트(10개) |

## 2. 1차 타깃 분류 규칙

신청이 들어오면 백엔드가 자동으로 세그먼트를 붙입니다. 시트 `segment` 열, 운영자 알림 제목, 일일 요약, 텔레그램에 표시됩니다.

| segment | 기준 | 처리 |
|---|---|---|
| `college` 전문대학(1차) | 폼에서 "전문대학" 선택 | 가이드 즉시 발송 · 안내 메일 D+3/7/14 · 리드 점수 +10 |
| `univ` 일반대학(1차) | "4년제 대학교" 선택 + 상위 30 아님 | 위와 같음 |
| `top30` 상위30 대학(2차 대기) | 이메일 도메인 또는 소속명이 상위 30 목록과 일치 | **가이드는 발송**(본인이 요청한 자료), 상태 `waitlist`, 안내(광고) 메일은 2차 시작 전까지 보류 |
| `research` 연구기관 | 연구기관 선택 또는 `.re.kr` | 기존 기획대로 |
| `other` 기타 | 그 외 | 기존 기획대로 |

- 상위 30 대학 신청도 **버리지 않습니다**. 직접 찾아온 신청이므로 운영자 알림·상담은 그대로 하고, 자동 안내 메일만 보류합니다(Gmail 하루 발송 한도도 1차 타깃에 먼저 씁니다).
- 상위 30 목록은 `Code.gs` 맨 위 `TOP30`에 있습니다. **국내 평판·평가에서 자주 상위권에 드는 대학으로 잡은 초안**이니 운영 기준에 맞게 고치세요.
  - 서울대, KAIST, 연세대, 고려대, POSTECH, 성균관대, 한양대, UNIST, 경희대, 이화여대, 중앙대, 서강대, GIST, DGIST, 한국외대, 서울시립대, 건국대, 동국대, 경북대, 부산대, 인하대, 아주대, 전남대, 세종대, 숙명여대, 국민대, 충남대, 홍익대, 가톨릭대, 전북대
  - 소속명은 "시작 부분"으로 비교합니다. 그래서 `동부산대`·`대구가톨릭대`·`한양여자대`·`인하공업전문대`·`경희사이버대` 등은 상위 30으로 잘못 분류되지 않습니다(테스트 T4).
  - 분교·캠퍼스(예: 한양대 ERICA, 고려대 세종)는 본교와 같이 상위 30으로 봅니다. 제외하려면 목록을 수정하세요.
- **2차 시작**: 시트 메뉴 `굿라이프맨 리드 → 2차 대상(상위 30개 대학) 안내 메일 시작`. 대기자 중 광고 동의자에게 "오늘" 기준 D+3부터 안내 메일이 나가고, 이후 신청은 바로 안내 대상이 됩니다.

## 3. 설치 순서 (약 30분)

1. **시트 만들기**: pjk8205088@gmail.com 계정으로 새 구글 시트 "굿라이프맨 리드 대장" 생성
2. **Apps Script 열기**: 시트 메뉴 `확장 프로그램 → Apps Script`
3. **코드 붙여넣기**: 기본 `Code.gs` 내용을 지우고 `lead-system/apps-script/Code.gs` 전체를 붙여넣기 → 저장
   - `프로젝트 설정(톱니바퀴) → 시간대`를 **Asia/Seoul**로. (또는 "appsscript.json 매니페스트 파일 표시"를 켜고 `appsscript.json` 내용을 붙여넣기)
4. **초기 설정 실행**: 편집기 위쪽 함수 선택에서 `setup` → 실행
   - 권한 승인 화면에서 `고급 → (안전하지 않은 페이지)로 이동 → 허용`. 본인 스크립트라 미인증 경고가 뜨는 것이 정상입니다.
   - 결과: 시트 `Leads`·`ConsentLog`·`ErrorLog`, 시간 트리거 3개(08시 요약·매시간 안내 메일·10시 2년 확인), 속성 `OWNER_EMAIL`·`HOLD_SEGMENTS`·`SHEET_ID` 자동 등록
5. **스크립트 속성 등록**: `프로젝트 설정 → 스크립트 속성`

   | 속성 | 값 | 필수 |
   |---|---|---|
   | `GUIDE_URL` | 도입 가이드 PDF 구글 드라이브 공유 링크("링크가 있는 모든 사용자 보기") | 권장(없으면 "담당자가 1영업일 안에 보내드립니다"로 회신) |
   | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | sns-marketing-agent와 같은 값 | 선택 |
   | `WEBINAR_URL`, `WEBINAR_INFO` | 설명회 신청 주소와 일정 문구(D+7 메일에 사용) | 선택 |
   | `DASHBOARD_TOKEN` | 시트를 새로고침한 뒤 메뉴 `굿라이프맨 리드 → ② 조회 토큰 새로 만들기`로 생성 | 조회 기능 쓸 때 |

6. **웹앱 배포**: `배포 → 새 배포 → 유형: 웹 앱`, 실행 사용자 **나**, 액세스 권한 **모든 사용자** → 배포 → 웹앱 주소(`…/exec`) 복사
   - 주소를 브라우저로 열어 `{"ok":true,"service":"goodlifeman-leads",…}`가 보이면 정상
7. **랜딩페이지 연결**: `assets/lead-config.js`의 `window.GLM_LEAD_ENDPOINT = '';` 따옴표 안에 웹앱 주소를 넣고 main 브랜치에 반영(1~2분 후 GitHub Pages 반영)
8. **테스트 신청**: 시트 메뉴 `③ 테스트 신청 1건 보내기` → 시트 1행, 운영자 알림 메일, 자동 회신, 텔레그램 확인
9. **실제 제출 테스트**: 휴대폰·PC에서 아래 4장 UTM 링크로 접속해 신청 → 시트 `utm_*`·`segment` 열 확인. 수신거부 링크도 한 번 눌러 확인
10. **운영 전환**: 예전 임시 터널(trycloudflare) 서버의 접수 기능을 끄고, 남은 신청 데이터가 있으면 `Leads` 시트로 옮기기

> **배포 주의**: 코드를 고친 뒤에는 `배포 → 배포 관리 → 편집(연필) → 버전: 새 버전 → 배포`로 갱신하세요. "새 배포"를 다시 만들면 주소가 바뀌어 랜딩페이지 접수가 끊깁니다.

## 4. 1차 유입 링크 (UTM)

기본 주소: `https://pjk8205088-hub.github.io/goodlifeman-ad-page/campus-ai.html`

| 채널 | 붙일 값 |
|---|---|
| Facebook 페이지 | `?utm_source=facebook&utm_medium=social&utm_campaign=campus_ai_p1&utm_content=post01` |
| Facebook 교수 그룹 | `?utm_source=fb_group&utm_medium=community&utm_campaign=campus_ai_p1&utm_content=그룹약칭` |
| Instagram | `?utm_source=instagram&utm_medium=social&utm_campaign=campus_ai_p1&utm_content=card01` |
| Threads | `?utm_source=threads&utm_medium=social&utm_campaign=campus_ai_p1&utm_content=post01` |
| 네이버 검색광고 | `?utm_source=naver&utm_medium=cpc&utm_campaign=campus_ai_search&utm_content=키워드그룹` |
| Google Ads | `?utm_source=google&utm_medium=cpc&utm_campaign=campus_ai_search&utm_content=키워드그룹` |
| 설명회 안내 | `?utm_source=webinar&utm_medium=event&utm_campaign=campus_ai_webinar_01` |
| 박람회·워크숍 부스 QR | `?utm_source=conference&utm_medium=offline&utm_campaign=행사약칭_2027` |
| 도입 교수 추천 | `?utm_source=referral&utm_medium=word_of_mouth&utm_campaign=campus_ai_p1` |

- 검색광고 1차 키워드 예: 전문대 교수 업무 자동화, 강의계획서 AI, 루브릭 자동 생성, 교육과정 문서 자동화, 현장실습 보고서 정리, 혁신지원사업 성과보고서, RISE 사업 보고서, 교수 AI 비서, 학과 행정 자동화
- 광고 플랫폼에서 특정 대학 소속만 정확히 빼기는 어렵습니다. 그래서 "상위 30 제외"는 ① 문구·키워드를 교육·행정 부담이 큰 현장에 맞추고 ② 접수 후 자동 분류(2장)로 처리합니다.
- 1차 대상이라도 **대학 홈페이지·학과 교수진 페이지·논문·학회 명부의 이메일로 직접 보내는 것은 금지**입니다(정보통신망법 제50조의2, 기획서 8.2). 학과 사무실 대표 메일 발송도 같습니다. 기관 제휴는 교수학습개발센터·산학협력단의 공식 제안 창구를 이용하세요.

## 5. 운영 메뉴 (시트 상단 `굿라이프맨 리드`)

- **선택한 행: 수신거부 처리** — 메일 답장·전화로 받은 수신거부를 같은 절차(상태 변경 + ConsentLog + 결과 통지 메일)로 처리
- **선택한 행: 개인정보 파기(삭제)** — Leads 행 삭제, ConsentLog에는 입증용 기록만 남김
- 상태 값: `new` → `nurturing` → `consulting` → `won`/`lost` (상담·계약 단계는 직접 변경), `unsubscribed`, `waitlist`(2차 대기)
- 리드 조회(에이전트 대시보드·텔레그램 `/leads`): `웹앱주소?action=leads&token=DASHBOARD_TOKEN&days=30` — 이메일 원문은 반환하지 않습니다. 구글이 다른 주소로 한 번 넘기므로(리다이렉트) 따라가도록 설정하세요.

## 6. 기획서와 다르게 구현한 점

| 항목 | 기획서 | 구현 | 이유 |
|---|---|---|---|
| 수신거부 확인 페이지 | 웹앱 주소 `?action=unsubscribe` | `unsubscribe.html`(GitHub Pages) → 확인 버튼을 눌러야 웹앱에 POST | Apps Script 화면은 "다른 사용자가 만든 앱" 경고 배너가 떠 신뢰가 떨어지고, 웹앱에서 HTML 화면을 열면 스크립트 함수를 외부에서 호출할 수 있는 통로가 생깁니다. 2단계 확인 원칙은 그대로입니다 |
| 폼 필드 | 4개 + 메모 | **소속 기관 유형** 추가 | 1차 타깃(전문대/일반대) 분류에 필요 |
| 동의 안내 | 4줄 | "자동 수집(유입 경로)"·"보관 위치(Google)" 2줄 추가 | 숨김 UTM 수집과 구글 서버 보관을 미리 알리기 위해 |
| 도메인 유형 | `.ac.kr` = 대학 | `.edu`도 대학 | skku.edu, dongguk.edu 등 |
| 상태 | 5개 | `waitlist` 추가, 상담 중(`consulting` 등) 리드가 수신거부하면 영업 상태는 유지하고 광고 동의만 철회 | 2차 대기 관리, 상담 이력 보존 |
| 오류 기록 | 기록만 | `ErrorLog` 시트 | 알림 실패를 시트에서 바로 확인 |

## 7. 테스트

```bash
node lead-system/test/run-tests.js
```

```bash
node lead-system/test/form-e2e.js
```

- `run-tests.js`: 구글 서비스를 흉내 낸 모의 환경에서 기획서 12장 시나리오(#1~#20, #22)와 1차 타깃 분류(T1~T12)를 실행합니다. 실제 Gmail·시트·트리거 동작은 3장 8~9단계에서 직접 확인해야 합니다.
- `form-e2e.js`: 실제 Chromium으로 세 페이지 폼과 수신거부 페이지를 다른 출처의 모의 접수 서버에 제출해, 사전 확인 요청(OPTIONS)이 생기지 않는지·동의 분리·UTM 기록을 확인합니다(12장 #21에 해당).

## 8. 운영 전 확인이 필요한 항목 (법률 자문 아님)

- **개인정보 처리방침 페이지**: 사이트에 아직 없습니다. 개인정보를 수집하므로 처리방침 공개가 필요합니다.
- **국외 보관 고지**: 신청 정보가 Google(시트·Gmail)에 저장됩니다. 동의 안내에 한 줄 넣었지만, 처리방침에 위탁·국외 이전 항목으로도 적어 두세요.
- **professor-ai.html 후기 4건·"-3.8시간"·"18:30 정시 퇴근"**: 손대지 않았습니다. 실제 고객 근거(동의서·전후 데이터)를 보관하거나 "예시" 표기가 필요합니다(기획서 3.1). `campus-ai.html`에는 후기를 넣지 않았고, 하루 일과는 "예시 시나리오"로 표기했습니다.
- 동의 문구를 바꾸면 `Code.gs`의 `CONSENT_TEXT_VERSION`도 함께 바꾸세요.
