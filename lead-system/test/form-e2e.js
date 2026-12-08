// 브라우저 실제 제출 검증 (기획서 12장 #4·#21 + 동의 분리·UTM 숨김 필드)
// 실행: node lead-system/test/form-e2e.js [스크린샷 폴더]
// 다른 출처(포트)의 모의 접수 서버로 보내 CORS 사전 확인 요청(OPTIONS)이 생기지 않는지 확인합니다.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..', '..');
const SHOT_DIR = process.argv[2] || '';
const SITE_PORT = 8701, API_PORT = 8702;
const ENDPOINT = `http://127.0.0.1:${API_PORT}/exec`;

const reqs = [];
let mode = 'ok';
const api = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => (body += c));
  req.on('end', () => {
    reqs.push({ method: req.method, type: req.headers['content-type'] || '', body });
    const cors = { 'Access-Control-Allow-Origin': '*' };
    if (req.method === 'OPTIONS') { res.writeHead(204, { ...cors, 'Access-Control-Allow-Headers': '*' }); return res.end(); }
    if (mode === 'down') { res.writeHead(502, cors); return res.end('Bad gateway'); }
    const p = JSON.parse(body || '{}');
    const out = p.action === 'unsubscribe'
      ? { ok: true, code: 'done', message: '수신거부가 완료되었습니다. 앞으로 안내 메일을 보내지 않습니다.' }
      : mode === 'invalid' ? { ok: false, error: '이메일 형식을 확인해 주세요.' }
      : { ok: true, message: '신청이 접수되었습니다. 입력하신 이메일로 도입 가이드를 보내드렸습니다.' };
    res.writeHead(200, { ...cors, 'Content-Type': 'application/json' });
    res.end(JSON.stringify(out));
  });
});
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.css': 'text/css' };
const siteServer = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const f = path.join(ROOT, decodeURIComponent(u.pathname));
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});

const results = [];
async function test(name, fn) {
  try { await fn(); results.push([true, name]); } catch (e) { results.push([false, name, e.message]); }
}

(async () => {
  await new Promise(r => api.listen(API_PORT, '127.0.0.1', r));
  await new Promise(r => siteServer.listen(SITE_PORT, '127.0.0.1', r));
  const browser = await chromium.launch();
  const ctx = await browser.newContext();
  const consoleErrors = [];
  // lead-config.js만 테스트 주소로 바꿔 끼움 (실제 파일은 수정하지 않음)
  await ctx.route('**/assets/lead-config.js', route => route.fulfill({
    contentType: 'text/javascript', body: `window.GLM_LEAD_ENDPOINT = ${JSON.stringify(ENDPOINT)};`,
  }));
  await ctx.route(/fonts\.(googleapis|gstatic)\.com|cdn\.jsdelivr\.net/, route => route.abort());
  const page = await ctx.newPage();
  page.on('console', m => { if (m.type() === 'error' && !/ERR_FAILED|net::|status of 502/.test(m.text())) consoleErrors.push(m.text()); });
  page.on('pageerror', e => consoleErrors.push(String(e)));
  const site = p => `http://127.0.0.1:${SITE_PORT}/${p}`;

  async function fill(formSel, { orgType = 'college', email = 'prof@college.ac.kr', privacy = true, marketing = false } = {}) {
    const f = page.locator(formSel);
    await f.locator(`input[name=org_type][value=${orgType}]`).check();
    await f.locator('input[name=name]').fill('김OO 교수');
    await f.locator('input[name=organization]').fill('OO대학 OO과');
    await f.locator('input[name=email]').fill(email);
    await f.locator('textarea[name=notes]').fill('사업 성과보고서 견적 문의');
    if (privacy) await f.locator('input[name=consent_privacy]').check();
    if (marketing) await f.locator('input[name=consent_marketing]').check();
  }
  const status = sel => page.locator(`${sel} [data-lead-status]`);

  await test('campus-ai: 필수 동의 없으면 브라우저가 제출을 막음(요청 0건)', async () => {
    await page.goto(site('campus-ai.html?utm_source=facebook&utm_medium=social&utm_campaign=campus_ai_p1&utm_content=post01'));
    reqs.length = 0;
    await fill('#campusLeadForm', { privacy: false });
    await page.locator('#campusLeadForm button[type=submit]').click();
    await page.waitForTimeout(400);
    assert.strictEqual(reqs.length, 0);
  });

  await test('campus-ai: 정상 제출 → 단순 요청(text/plain)·사전 확인 없음·동의 분리·UTM·숨김 필드', async () => {
    reqs.length = 0;
    await page.locator('#campusLeadForm input[name=consent_privacy]').check();
    await page.locator('#campusLeadForm button[type=submit]').click();
    await page.waitForFunction(() => document.querySelector('#campusLeadForm [data-lead-status]').dataset.tone === 'ok');
    assert.strictEqual(reqs.filter(r => r.method === 'OPTIONS').length, 0, '사전 확인 요청 없음');
    assert.strictEqual(reqs.length, 1);
    assert.match(reqs[0].type, /^text\/plain/);
    const p = JSON.parse(reqs[0].body);
    assert.strictEqual(p.consent_privacy, true);
    assert.strictEqual(p.consent_marketing, false);
    assert.strictEqual(p.org_type, 'college');
    assert.strictEqual(p.email, 'prof@college.ac.kr');
    assert.deepStrictEqual([p.utm_source, p.utm_medium, p.utm_campaign, p.utm_content], ['facebook', 'social', 'campus_ai_p1', 'post01']);
    assert.strictEqual(p.website, '');
    assert.strictEqual(p.page, 'campus-ai');
    assert.match(p.source_url, /campus-ai\.html\?utm_source=facebook/);
    assert.match(await status('#campusLeadForm').textContent(), /도입 가이드를 보내드렸습니다/);
    assert.strictEqual(await page.locator('#campusLeadForm input[name=email]').inputValue(), '', '폼 초기화');
    assert.strictEqual(await page.locator('#campusLeadForm input[name=utm_source]').inputValue(), 'facebook', '초기화 뒤에도 UTM 유지');
  });

  await test('campus-ai: 서버 검증 오류 → 오류 문구 표시', async () => {
    mode = 'invalid';
    await fill('#campusLeadForm', { marketing: true });
    await page.locator('#campusLeadForm button[type=submit]').click();
    await page.waitForFunction(() => document.querySelector('#campusLeadForm [data-lead-status]').dataset.tone === 'error');
    assert.match(await status('#campusLeadForm').textContent(), /이메일 형식을 확인/);
    assert.strictEqual(JSON.parse(reqs.at(-1).body).consent_marketing, true);
  });

  await test('campus-ai: 접수 서버 장애 → 전화·이메일 안내 문구(현행 유지)', async () => {
    mode = 'down';
    await page.locator('#campusLeadForm button[type=submit]').click();
    await page.waitForFunction(() => document.querySelector('#campusLeadForm [data-lead-status]').dataset.tone === 'error' &&
      /010-8642-5432/.test(document.querySelector('#campusLeadForm [data-lead-status]').textContent));
    assert.strictEqual(await page.locator('#campusLeadForm button[type=submit]').isDisabled(), false, '버튼 복구');
    mode = 'ok';
  });

  await test('UTM은 같은 탭에서 다른 페이지로 옮겨도 유지 → professor-ai 제출', async () => {
    await page.goto(site('professor-ai.html'));
    reqs.length = 0;
    await fill('#profLeadForm', { orgType: 'research', email: 'r@kist.re.kr', marketing: true });
    await page.locator('#profLeadForm button[type=submit]').click();
    await page.waitForFunction(() => document.querySelector('#profLeadForm [data-lead-status]').dataset.tone === 'ok');
    const p = JSON.parse(reqs[0].body);
    assert.strictEqual(reqs.filter(r => r.method === 'OPTIONS').length, 0);
    assert.strictEqual(p.page, 'professor-ai');
    assert.strictEqual(p.org_type, 'research');
    assert.strictEqual(p.consent_marketing, true);
    assert.strictEqual(p.utm_campaign, 'campus_ai_p1');
  });

  await test('index: 자료 신청 폼 제출 + 토스트', async () => {
    await page.goto(site('index.html?utm_source=naver&utm_medium=cpc&utm_campaign=prof_ai_search'));
    reqs.length = 0;
    await fill('#uniLeadForm', { orgType: 'univ', email: 'u@hoseo.ac.kr' });
    await page.locator('#uniLeadForm button[type=submit]').click();
    await page.waitForFunction(() => document.getElementById('toast').classList.contains('show'));
    const p = JSON.parse(reqs[0].body);
    assert.strictEqual(p.page, 'index');
    assert.strictEqual(p.utm_source, 'naver');
    assert.strictEqual(p.consent_marketing, false);
  });

  await test('봇 차단 칸은 사람에게 보이지 않음', async () => {
    for (const [file, sel] of [['campus-ai.html', '#campusLeadForm'], ['professor-ai.html', '#profLeadForm'], ['index.html', '#uniLeadForm']]) {
      await page.goto(site(file));
      const box = await page.locator(`${sel} input[name=website]`).boundingBox();
      assert.ok(!box || box.x < 0 || box.width <= 1, file);
    }
  });

  await test('unsubscribe: 페이지를 여는 것만으로는 처리 안 됨, 버튼 클릭 시 1회 POST', async () => {
    reqs.length = 0;
    const t = '3f2b8c1e-9a4d-4e7b-8c2a-1d5e6f7a8b9c';
    await page.goto(site('unsubscribe.html?t=' + t));
    await page.waitForTimeout(400);
    assert.strictEqual(reqs.length, 0);
    await page.locator('#confirmBtn').click();
    await page.waitForFunction(() => document.getElementById('result').className === 'ok');
    assert.deepStrictEqual(JSON.parse(reqs[0].body), { action: 'unsubscribe', token: t });
    assert.strictEqual(reqs.filter(r => r.method === 'OPTIONS').length, 0);
    await page.goto(site('unsubscribe.html?t=bad'));
    assert.strictEqual(await page.locator('#confirmBtn').isDisabled(), true);
  });

  await test('접수 주소 미설정 시 전화·이메일 안내', async () => {
    const ctx2 = await browser.newContext();
    await ctx2.route(/fonts\.(googleapis|gstatic)\.com|cdn\.jsdelivr\.net/, route => route.abort());
    const p2 = await ctx2.newPage();
    await p2.goto(site('campus-ai.html'));
    const f = p2.locator('#campusLeadForm');
    await f.locator('input[name=org_type][value=univ]').check();
    await f.locator('input[name=name]').fill('a');
    await f.locator('input[name=organization]').fill('b');
    await f.locator('input[name=email]').fill('a@b.ac.kr');
    await f.locator('input[name=consent_privacy]').check();
    await f.locator('button[type=submit]').click();
    assert.match(await f.locator('[data-lead-status]').textContent(), /010-8642-5432/);
    await ctx2.close();
  });

  await test('콘솔 오류 없음', async () => { assert.deepStrictEqual(consoleErrors, []); });

  if (SHOT_DIR) {
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const shots = [
      ['campus-desktop.png', { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 }, 'campus-ai.html', true],
      ['campus-mobile.png', { ...require('playwright').devices['iPhone 13'] }, 'campus-ai.html', true],
      ['campus-form-desktop.png', { viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 2 }, 'campus-ai.html#apply', false],
      ['professor-form.png', { viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 2 }, 'professor-ai.html#apply', false],
      ['unsubscribe.png', { viewport: { width: 800, height: 640 }, deviceScaleFactor: 2 }, 'unsubscribe.html?t=3f2b8c1e-9a4d-4e7b-8c2a-1d5e6f7a8b9c', false],
    ];
    for (const [name, opts, url, full] of shots) {
      const c = await browser.newContext(opts);
      const p = await c.newPage();
      await p.goto(site(url), { waitUntil: 'networkidle' });
      if (url.includes('#apply')) await p.locator('#apply').scrollIntoViewIfNeeded();
      if (url.includes('#apply')) await p.locator('.consent-box details').first().evaluate(d => (d.open = true));
      await p.waitForTimeout(300);
      await p.screenshot({ path: path.join(SHOT_DIR, name), fullPage: full });
      await c.close();
    }
  }

  await browser.close();
  api.close(); siteServer.close();
  let fail = 0;
  for (const [ok, name, msg] of results) {
    console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n     → ' + msg));
    if (!ok) fail++;
  }
  console.log(`\n${results.length - fail}/${results.length} 통과`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
