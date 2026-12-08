// Google Apps Script 서비스 흉내(모의 환경). Code.gs를 Node에서 실행해 시나리오를 검증합니다.
'use strict';
const vm = require('vm');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CODE_PATH = path.join(__dirname, '..', 'apps-script', 'Code.gs');

function createEnv() {
  const clock = { now: Date.parse('2026-12-09T01:30:00Z') }; // 수요일 10:30 KST
  const RealDate = Date;
  class FakeDate extends RealDate {
    constructor(...a) { if (a.length === 0) super(clock.now); else super(...a); }
    static now() { return clock.now; }
  }

  class Range {
    constructor(sheet, r, c, nr, nc) { Object.assign(this, { sheet, r, c, nr, nc }); }
    getValues() {
      const out = [];
      for (let i = 0; i < this.nr; i++) {
        const row = this.sheet.rows[this.r - 1 + i] || [];
        const vals = [];
        for (let j = 0; j < this.nc; j++) { const v = row[this.c - 1 + j]; vals.push(v === undefined ? '' : v); }
        out.push(vals);
      }
      return out;
    }
    getValue() { return this.getValues()[0][0]; }
    setValue(v) {
      while (this.sheet.rows.length < this.r) this.sheet.rows.push([]);
      this.sheet.rows[this.r - 1][this.c - 1] = v;
      return this;
    }
    getRow() { return this.r; }
    setNumberFormat() { return this; }
  }
  class Sheet {
    constructor(name) { this.name = name; this.rows = []; }
    getName() { return this.name; }
    appendRow(a) { this.rows.push(a.slice()); return this; }
    getLastRow() { return this.rows.length; }
    getLastColumn() { return Math.max(0, ...this.rows.map(r => r.length)); }
    getMaxRows() { return Math.max(1000, this.rows.length); }
    getDataRange() { return new Range(this, 1, 1, Math.max(1, this.rows.length), Math.max(1, this.getLastColumn())); }
    getRange(r, c, nr = 1, nc = 1) { return new Range(this, r, c, nr, nc); }
    setFrozenRows() { return this; }
    deleteRow(r) { this.rows.splice(r - 1, 1); }
    objects() {
      const [head, ...rest] = this.rows;
      return rest.map(r => Object.fromEntries(head.map((h, i) => [h, r[i] === undefined ? '' : r[i]])));
    }
  }
  const sheets = {};
  const ss = {
    getId: () => 'SHEET-1',
    getSheetByName: n => sheets[n] || null,
    insertSheet: n => (sheets[n] = new Sheet(n)),
  };

  const props = {};
  const scriptProps = {
    getProperty: k => (k in props ? props[k] : null),
    setProperty: (k, v) => { props[k] = String(v); return scriptProps; },
    deleteProperty: k => { delete props[k]; return scriptProps; },
  };

  const mails = [];
  const state = { quota: 100, lockFail: false, mailFail: false };
  const MailApp = {
    sendEmail: o => {
      if (state.mailFail || state.quota <= 0) throw new Error('Service invoked too many times for one day: email.');
      state.quota--; mails.push(o);
    },
    getRemainingDailyQuota: () => state.quota,
  };
  const fetches = [];
  const triggers = [];
  const triggerBuilder = fn => {
    const t = { fn, spec: [] };
    const b = {
      timeBased: () => b, atHour: h => (t.spec.push('atHour:' + h), b), everyDays: n => (t.spec.push('everyDays:' + n), b),
      everyHours: n => (t.spec.push('everyHours:' + n), b), inTimezone: z => (t.spec.push('tz:' + z), b),
      create: () => { const tr = { getHandlerFunction: () => fn, spec: t.spec }; triggers.push(tr); return tr; },
    };
    return b;
  };
  const errors = [];

  const sandbox = {
    Date: FakeDate,
    console: { log() {}, warn() {}, error: m => errors.push(String(m)) },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      openById: () => ss,
      getUi: () => { throw new Error('UI 없음(테스트 환경)'); },
    },
    PropertiesService: { getScriptProperties: () => scriptProps },
    MailApp,
    LockService: {
      getScriptLock: () => ({
        waitLock() { if (state.lockFail) throw new Error('Lock timeout'); },
        tryLock() { return !state.lockFail; },
        releaseLock() {},
      }),
    },
    UrlFetchApp: { fetch: (url, o) => { fetches.push({ url, o }); return { getResponseCode: () => 200 }; } },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: s => ({ s, mime: null, setMimeType(m) { this.mime = m; return this; }, getContent() { return this.s; } }),
    },
    Utilities: { getUuid: () => crypto.randomUUID() },
    ScriptApp: {
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: t => { const i = triggers.indexOf(t); if (i >= 0) triggers.splice(i, 1); },
      newTrigger: triggerBuilder,
    },
    Session: { getEffectiveUser: () => ({ getEmail: () => 'owner@example.com' }) },
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(CODE_PATH, 'utf8'), ctx, { filename: 'Code.gs' });

  const api = {
    ctx, clock, props, mails, fetches, triggers, errors, state, sheets, Date: FakeDate,
    /** 한국시간 'YYYY-MM-DDTHH:mm' 으로 시계 이동 */
    setKst(s) { clock.now = RealDate.parse(s + ':00+09:00'); },
    advanceDays(n) { clock.now += n * 86400000; },
    post(obj) { return JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(obj), type: 'text/plain' }, parameter: {} }).getContent()); },
    postForm(params) {
      const body = new URLSearchParams(params).toString();
      return JSON.parse(ctx.doPost({ postData: { contents: body, type: 'application/x-www-form-urlencoded' }, parameter: params }).getContent());
    },
    get(params) { return JSON.parse(ctx.doGet({ parameter: params }).getContent()); },
    leads() { return sheets.Leads ? sheets.Leads.objects() : []; },
    consent() { return sheets.ConsentLog ? sheets.ConsentLog.objects() : []; },
    errorLog() { return sheets.ErrorLog ? sheets.ErrorLog.objects() : []; },
    clearMails() { mails.length = 0; fetches.length = 0; },
  };
  return api;
}

module.exports = { createEnv };
