/*
 * 굿라이프맨 리드 신청 폼 공통 스크립트 (기획서 5.1)
 * - form[data-lead-form] 에 자동 연결
 * - 숨김 필드: website(봇 차단), utm_source·medium·campaign·content, source_url, page
 * - 동의 분리: consent_privacy(필수) / consent_marketing(선택)
 * - Content-Type을 지정하지 않은 단순 요청(text/plain)으로 보내 브라우저 사전 확인 요청(CORS preflight)을 피합니다.
 */
(function () {
  'use strict';

  var UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'];
  var TEXT_KEYS = ['name', 'organization', 'org_type', 'email', 'interest', 'notes', 'website', 'source_url', 'page'];
  var STORE_KEY = 'glm_utm';
  var FALLBACK = '010-8642-5432 또는 pjk8205088@gmail.com으로 연락 주시면 바로 안내해 드립니다.';
  var TIMEOUT_MS = 20000;

  /** 주소의 UTM 값을 읽고, 같은 탭에서 페이지를 옮겨도 유지되도록 보관 */
  function readUtm() {
    var params = new URLSearchParams(window.location.search);
    var found = {};
    var has = false;
    UTM_KEYS.forEach(function (k) {
      var v = params.get(k);
      if (v) { found[k] = v.slice(0, 100); has = true; }
    });
    try {
      if (has) { sessionStorage.setItem(STORE_KEY, JSON.stringify(found)); return found; }
      return JSON.parse(sessionStorage.getItem(STORE_KEY) || '{}') || {};
    } catch (e) {
      return found;
    }
  }

  function setField(form, name, value) {
    var el = form.querySelector('[name="' + name + '"]');
    if (el) el.value = value || '';
  }

  function fillHidden(form) {
    var utm = readUtm();
    UTM_KEYS.forEach(function (k) { setField(form, k, utm[k]); });
    setField(form, 'source_url', window.location.href.slice(0, 500));
    setField(form, 'page', form.getAttribute('data-page') || (window.location.pathname.split('/').pop() || 'index.html'));
  }

  function collect(form) {
    var fd = new FormData(form);
    var p = {};
    TEXT_KEYS.concat(UTM_KEYS).forEach(function (k) {
      var v = fd.get(k);
      p[k] = v == null ? '' : String(v).trim();
    });
    p.consent_privacy = !!form.querySelector('[name="consent_privacy"]:checked');
    p.consent_marketing = !!form.querySelector('[name="consent_marketing"]:checked');
    return p;
  }

  function init(form) {
    var btn = form.querySelector('[type="submit"]');
    var statusEl = form.querySelector('[data-lead-status]');
    var idleLabel = btn ? btn.textContent : '';
    var busy = false;

    function show(msg, tone) {
      if (!statusEl) return;
      statusEl.textContent = msg;
      statusEl.setAttribute('data-tone', tone || '');
      statusEl.style.color = tone === 'ok' ? '#38bdf8' : tone === 'error' ? '#f87171' : '';
    }
    function setBusy(on) {
      busy = on;
      if (!btn) return;
      btn.disabled = on;
      btn.textContent = on ? '접수 중...' : idleLabel;
    }

    fillHidden(form);

    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      if (busy) return;
      var payload = collect(form);
      if (!payload.consent_privacy) { show('[필수] 개인정보 수집·이용에 동의해 주세요.', 'error'); return; }
      var endpoint = window.GLM_LEAD_ENDPOINT;
      if (!endpoint) { show('현재 온라인 접수를 준비 중입니다. ' + FALLBACK, 'error'); return; }

      setBusy(true);
      show('신청 정보를 안전하게 전송하고 있습니다...', '');
      var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, TIMEOUT_MS);

      fetch(endpoint, { method: 'POST', body: JSON.stringify(payload), signal: ctrl ? ctrl.signal : undefined })
        .then(function (res) { return res.json(); })
        .then(function (data) {
          if (data && data.ok) {
            show(data.message || '신청이 접수되었습니다.', 'ok');
            form.reset();
            fillHidden(form);
            form.dispatchEvent(new CustomEvent('glm:lead-success', { detail: data }));
          } else {
            show(((data && data.error) || '접수에 실패했습니다.') + ' 계속 안 되면 ' + FALLBACK, 'error');
          }
        })
        .catch(function () {
          show('일시적인 오류로 접수하지 못했습니다. ' + FALLBACK, 'error');
        })
        .then(function () {
          clearTimeout(timer);
          setBusy(false);
        });
    });
  }

  function boot() {
    var forms = document.querySelectorAll('form[data-lead-form]');
    for (var i = 0; i < forms.length; i++) init(forms[i]);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
