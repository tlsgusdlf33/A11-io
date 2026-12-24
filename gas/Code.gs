/** A11 계획형 자산관리 — 사용자 시트 스크립트 (공개). 계좌 데이터는 사용자 시트 밖으로 나가지 않으며, 카톡 문구만 중계 서버로 전송됨. */
const RELAY_URL = 'https://script.google.com/macros/s/RELAY_DEPLOYMENT_ID/exec'; // relay 배포 후 교체 (docs/sheet-launch.md)
const SITE_URL = 'https://tlsgusdlf33.github.io/A11-io/';
const S = { EXP: '고정지출', ACC: '계좌', SUM: '요약', LOG: '변동기록' };
const OWN_TRIGGERS = ['onBalanceEdit', 'checkChanges', 'sendReport', 'featureDailyCheck'];
const won = n => Math.round(Number(n) || 0).toLocaleString('ko-KR') + '원';

function onOpen() {
  SpreadsheetApp.getUi().createMenu('A11')
    .addItem('① 초기 설정', 'setup').addItem('② 카카오 연결', 'connectKakao')
    .addItem('③ 기능 시트 만들기·갱신', 'refreshAllFeatures')
    .addItem('순자산 스냅샷 기록', 'recordNetWorthWithPrompt')
    .addItem('지금 보고서 보내기', 'sendReport').addToUi();
}

/**
 * 초기 설정. 재실행해도 안전하다:
 * - 기존 시트의 사용자 입력 행은 건드리지 않고, 비어 있는 머리글과 계산 수식 셀만 갱신한다.
 * - 트리거는 A11 소유 핸들러(OWN_TRIGGERS)만 지우고 다시 만든다. 사용자가 만든 다른 트리거는 보존.
 * - 스냅샷이 이미 있으면 덮어쓰지 않는다(재실행으로 미확인 변동이 사라지지 않게).
 */
function setup() {
  const ss = SpreadsheetApp.getActive();
  sheet_(ss, S.EXP, ['항목', '금액', '주기(개월)', '결제일', '출금계좌', '월환산', '기준월(선택)'], [
    ['월세', 500000, 1, 25, '생활비통장'], ['통신비', 55000, 1, 10, '생활비통장'], ['자동차보험', 900000, 12, 3, '비상금통장', '', 3]]);
  ss.getSheetByName(S.EXP).getRange('F2').setFormula('=ARRAYFORMULA(IF(B2:B="",,B2:B/IF(C2:C="",1,C2:C)))');
  sheet_(ss, S.ACC, ['계좌명', '은행', '잔고', '월 고정지출', '가능 개월', '갱신일'], [
    ['생활비통장', '은행A', 3000000], ['비상금통장', '은행B', 5000000]]);
  const a = ss.getSheetByName(S.ACC);
  a.getRange('D2').setFormula(`=ARRAYFORMULA(IF(A2:A="",,SUMIF('${S.EXP}'!E2:E,A2:A,'${S.EXP}'!F2:F)))`);
  a.getRange('E2').setFormula('=ARRAYFORMULA(IF(A2:A="",,IF(D2:D=0,"-",ROUNDDOWN(C2:C/D2:D,1))))');
  try {
    const rule = SpreadsheetApp.newDataValidation()
      .requireValueInRange(a.getRange('A2:A200'), true).setAllowInvalid(true).build();
    ss.getSheetByName(S.EXP).getRange('E2:E200').setDataValidation(rule);
  } catch (e) { console.warn('dropdown fail', e); }
  const sum = sheet_(ss, S.SUM, ['지표', '값'], [
    ['총 잔고', `=SUM('${S.ACC}'!C2:C)`], ['월 고정지출', `=SUM('${S.EXP}'!F2:F)`],
    ['버틸 수 있는 개월', '=IF(B3=0,"-",ROUNDDOWN(B2/B3,1))'], ['소진 예상월', '=IF(B3=0,"-",TEXT(EDATE(TODAY(),INT(B4)),"yyyy-mm"))']]);
  if (!sum.created) {
    sum.sh.getRange('B2').setFormula(`=SUM('${S.ACC}'!C2:C)`);
    sum.sh.getRange('B3').setFormula(`=SUM('${S.EXP}'!F2:F)`);
    sum.sh.getRange('B4').setFormula('=IF(B3=0,"-",ROUNDDOWN(B2/B3,1))');
    sum.sh.getRange('B5').setFormula('=IF(B3=0,"-",TEXT(EDATE(TODAY(),INT(B4)),"yyyy-mm"))');
  }
  sheet_(ss, S.LOG, ['시각', '계좌', '이전', '현재', '변동'], []);
  ScriptApp.getProjectTriggers()
    .filter(t => OWN_TRIGGERS.indexOf(t.getHandlerFunction()) >= 0)
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('onBalanceEdit').forSpreadsheet(ss).onEdit().create();
  ScriptApp.newTrigger('checkChanges').timeBased().everyHours(1).create();
  ScriptApp.newTrigger('sendReport').timeBased().onMonthDay(1).atHour(9).create();
  ScriptApp.newTrigger('featureDailyCheck').timeBased().everyDays(1).atHour(9).create();
  setupFeatures();
  if (!PropertiesService.getDocumentProperties().getProperty('snap')) snapshot_();
  flushPending_();
}

/** 시트가 없으면 만들고, 있으면 비어 있는 머리글 셀만 채운다(사용자 입력 보존). */
function sheet_(ss, name, head, rows) {
  let sh = ss.getSheetByName(name);
  if (sh) {
    const cur = sh.getRange(1, 1, 1, head.length).getValues()[0];
    head.forEach((h, i) => { if (cur[i] === '' || cur[i] == null) sh.getRange(1, i + 1).setValue(h); });
    return { sh, created: false };
  }
  sh = ss.insertSheet(name);
  sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
  if (rows.length) rows.forEach((r, i) => sh.getRange(i + 2, 1, 1, r.length).setValues([r]));
  sh.setFrozenRows(1);
  return { sh, created: true };
}

/** 계좌명·잔고 셀(계좌!A:C) 편집 시. 이름 변경도 감지 대상이라 A열 포함. */
function onBalanceEdit(e) {
  const r = e && e.range;
  if (!r || r.getSheet().getName() !== S.ACC || r.getColumn() > 3 || r.getRow() < 2) return;
  if (r.getLastColumn() >= 3) {
    r.getSheet().getRange(r.getRow(), 6, r.getNumRows()).setValue(new Date());
  }
  checkChanges();
}

function balances_() {
  const sh = SpreadsheetApp.getActive().getSheetByName(S.ACC);
  if (!sh) return {};
  const v = sh.getDataRange().getValues().slice(1);
  const out = {};
  v.forEach(r => {
    const name = String(r[0] == null ? '' : r[0]).trim();
    if (!name) return;
    const n = Number(String(r[2] == null ? '' : r[2]).replace(/,/g, ''));
    out[name] = (out[name] || 0) + (isFinite(n) ? n : 0);
  });
  return out;
}
function snapshot_(b) { PropertiesService.getDocumentProperties().setProperty('snap', JSON.stringify(b || balances_())); }

/**
 * 순수 비교 함수(단위 테스트 가능).
 * - changed: 양쪽에 있고 금액이 다른 계좌
 * - added: 새 계좌(전액을 변동으로 취급하지 않음)
 * - removed: 사라진 계좌(삭제 또는 이름 변경)
 * - renamed: 삭제 1건+추가 1건이고 잔고가 같으면 이름 변경으로 추정(휴리스틱, 확정 아님)
 */
function diffBalances_(prev, now) {
  prev = prev || {}; now = now || {};
  const changed = [], added = [], removed = [];
  Object.keys(now).forEach(k => {
    if (!(k in prev)) added.push({ name: k, balance: now[k] });
    else if (now[k] !== prev[k]) changed.push({ name: k, prev: prev[k], now: now[k], delta: now[k] - prev[k] });
  });
  Object.keys(prev).forEach(k => { if (!(k in now)) removed.push({ name: k, balance: prev[k] }); });
  let renamed = null;
  if (added.length === 1 && removed.length === 1 && added[0].balance === removed[0].balance) {
    renamed = { from: removed[0].name, to: added[0].name, balance: added[0].balance };
    added.length = 0; removed.length = 0;
  }
  return { changed, added, removed, renamed };
}

function checkChanges() {
  const lock = LockService.getDocumentLock();
  if (!lock.tryLock(10000)) return;
  try {
    const now = balances_();
    let prev = {};
    try { prev = JSON.parse(PropertiesService.getDocumentProperties().getProperty('snap') || '{}'); } catch (e) { prev = {}; }
    const d = diffBalances_(prev, now);
    const log = SpreadsheetApp.getActive().getSheetByName(S.LOG);
    const lines = [], at = new Date();
    d.changed.forEach(c => {
      if (log) log.appendRow([at, c.name, c.prev, c.now, c.delta]);
      lines.push(`${c.name} ${c.delta > 0 ? '+' : ''}${won(c.delta)} → ${won(c.now)}`);
    });
    d.added.forEach(x => {
      if (log) log.appendRow([at, x.name + ' (새 계좌)', '', x.balance, '']);
      lines.push(`새 계좌 등록: ${x.name} ${won(x.balance)}`);
    });
    d.removed.forEach(x => {
      if (log) log.appendRow([at, x.name + ' (삭제/이름변경)', x.balance, '', '']);
      lines.push(`계좌 사라짐(삭제 또는 이름 변경): ${x.name} (이전 ${won(x.balance)})`);
    });
    if (d.renamed) {
      if (log) log.appendRow([at, d.renamed.from + ' → ' + d.renamed.to + ' (이름 변경 추정)', d.renamed.balance, d.renamed.balance, 0]);
      lines.push(`계좌 이름 변경 추정: ${d.renamed.from} → ${d.renamed.to} (${won(d.renamed.balance)})`);
    }
    snapshot_(now);
    if (lines.length) notify_('[잔고 변동]\n' + lines.join('\n') + '\n' + summary_());
    else flushPending_();
  } finally { lock.releaseLock(); }
}

function summary_() {
  SpreadsheetApp.flush();
  const sh = SpreadsheetApp.getActive().getSheetByName(S.SUM);
  if (!sh) return '요약 시트가 없어요. A11 → ① 초기 설정을 실행하세요.';
  const v = sh.getRange('B2:B5').getValues().flat();
  const total = Number(v[0]) || 0, monthly = Number(v[1]) || 0;
  if (monthly <= 0) return `총잔고 ${won(total)} / 월고정 0원\n고정지출을 입력하면 버틸 수 있는 기간을 계산해요`;
  const months = Math.floor(total / monthly * 10) / 10;
  const until = Utilities.formatDate(new Date(new Date().setMonth(new Date().getMonth() + Math.floor(months))), 'Asia/Seoul', 'yyyy-MM');
  return `총잔고 ${won(total)} / 월고정 ${won(monthly)}\n버틸 수 있는 기간 ${months}개월 (~${until})`;
}
function sendReport() {
  let extra = '';
  try {
    const net = recordNetWorthSnapshot();
    extra += '\n순자산 ' + won(net.net) + (net.delta === null ? '' : ' (전월 대비 ' + (net.delta >= 0 ? '+' : '') + won(net.delta) + ')');
    const emg = refreshEmergency_();
    if (emg) extra += '\n비상금 ' + emg.status + ' (적정 ' + won(emg.target) + ')';
  } catch (e) { console.warn('feature report fail', e); }
  notify_('[월간 자산 계획]\n' + summary_() + extra);
}

/* ---- 카카오 (중계 서버 경유) ----
 * uid는 식별자, key는 발송·연결용 비밀이다. 둘 다 사용자 속성(UserProperties)에만 저장되고
 * 시트 셀에는 적히지 않는다. relay는 key의 해시만 보관해 대조한다. */
function cred_() {
  const p = PropertiesService.getUserProperties();
  if (!p.getProperty('uid')) p.setProperty('uid', Utilities.getUuid() + Utilities.getUuid());
  if (!p.getProperty('key')) p.setProperty('key', Utilities.getUuid() + Utilities.getUuid());
  return { uid: p.getProperty('uid'), key: p.getProperty('key') };
}
function connectKakao() {
  if (RELAY_URL.indexOf('RELAY_DEPLOYMENT_ID') >= 0) {
    SpreadsheetApp.getUi().alert('중계 서버가 아직 연결되지 않았어요. 운영자가 relay 배포 후 RELAY_URL을 교체해야 합니다.');
    return;
  }
  const c = cred_();
  const url = RELAY_URL + '?uid=' + encodeURIComponent(c.uid) + '&key=' + encodeURIComponent(c.key);
  SpreadsheetApp.getUi().showModalDialog(HtmlService.createHtmlOutput(
    `<p>아래 버튼으로 카카오 로그인 후 "나에게 보내기"에 동의하세요.</p><a href="${url}" target="_blank">카카오 연결하기</a>`).setHeight(120), '카카오 연결');
}

/** 발송 실패 시 큐(DocumentProperties 'pending')에 남겨 다음 점검 때 재시도한다. 최대 20건, 오래된 것부터. */
function notify_(text) {
  const p = PropertiesService.getDocumentProperties();
  let q = [];
  try { q = JSON.parse(p.getProperty('pending') || '[]'); } catch (e) { q = []; }
  q.push({ at: new Date().toISOString(), text: String(text).slice(0, 195) });
  if (q.length > 20) q = q.slice(q.length - 20);
  p.setProperty('pending', JSON.stringify(q));
  flushPending_();
}
function flushPending_() {
  const p = PropertiesService.getDocumentProperties();
  let q = [];
  try { q = JSON.parse(p.getProperty('pending') || '[]'); } catch (e) { q = []; }
  while (q.length) {
    if (!kakao_(q[0].text)) break;
    q.shift();
    p.setProperty('pending', JSON.stringify(q));
  }
}
/** 성공 true / 실패 false. 자리표시자·네트워크 오류·중계 오류 모두 false로 큐에 남는다. */
function kakao_(text) {
  if (RELAY_URL.indexOf('RELAY_DEPLOYMENT_ID') >= 0) { console.warn('relay not configured'); return false; }
  try {
    const c = cred_();
    const res = UrlFetchApp.fetch(RELAY_URL, { method: 'post', contentType: 'application/json',
      payload: JSON.stringify({ uid: c.uid, key: c.key, text: String(text).slice(0, 195), link: SITE_URL }),
      muteHttpExceptions: true });
    const ok = /"ok":true/.test(res.getContentText());
    if (!ok) console.warn('kakao fail', res.getResponseCode(), res.getContentText().slice(0, 200));
    return ok;
  } catch (e) { console.warn('kakao exception', e); return false; }
}
