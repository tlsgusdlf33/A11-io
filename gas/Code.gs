/** A11 계획형 자산관리 — 사용자 시트 스크립트 (공개). 계좌 데이터는 사용자 시트 밖으로 나가지 않으며, 카톡 문구만 중계 서버로 전송됨. */
const RELAY_URL = 'https://script.google.com/macros/s/RELAY_DEPLOYMENT_ID/exec'; // relay 배포 후 교체
const SITE_URL = 'https://tlsgusdlf33.github.io/A11-io/';
const S = { EXP: '고정지출', ACC: '계좌', SUM: '요약', LOG: '변동기록' };
const won = n => Math.round(n).toLocaleString('ko-KR') + '원';

function onOpen() {
  SpreadsheetApp.getUi().createMenu('A11')
    .addItem('① 초기 설정', 'setup').addItem('② 카카오 연결', 'connectKakao')
    .addItem('③ 기능 시트 만들기·갱신', 'refreshAllFeatures')
    .addItem('순자산 스냅샷 기록', 'recordNetWorthWithPrompt')
    .addItem('지금 보고서 보내기', 'sendReport').addToUi();
}

function setup() {
  const ss = SpreadsheetApp.getActive();
  sheet_(ss, S.EXP, ['항목', '금액', '주기(개월)', '결제일', '출금계좌', '월환산'], [
    ['월세', 500000, 1, 25, '생활비통장'], ['통신비', 55000, 1, 10, '생활비통장'], ['자동차보험', 900000, 12, 3, '비상금통장']]);
  ss.getSheetByName(S.EXP).getRange('F2').setFormula('=ARRAYFORMULA(IF(B2:B="",,B2:B/IF(C2:C="",1,C2:C)))');
  sheet_(ss, S.ACC, ['계좌명', '은행', '잔고', '월 고정지출', '가능 개월', '갱신일'], [
    ['생활비통장', '은행A', 3000000], ['비상금통장', '은행B', 5000000]]);
  const a = ss.getSheetByName(S.ACC);
  a.getRange('D2').setFormula(`=ARRAYFORMULA(IF(A2:A="",,SUMIF('${S.EXP}'!E2:E,A2:A,'${S.EXP}'!F2:F)))`);
  a.getRange('E2').setFormula('=ARRAYFORMULA(IF(A2:A="",,IF(D2:D=0,"-",ROUNDDOWN(C2:C/D2:D,1))))');
  sheet_(ss, S.SUM, ['지표', '값'], [
    ['총 잔고', `=SUM('${S.ACC}'!C2:C)`], ['월 고정지출', `=SUM('${S.EXP}'!F2:F)`],
    ['버틸 수 있는 개월', '=IF(B3=0,"-",ROUNDDOWN(B2/B3,1))'], ['소진 예상월', '=IF(B3=0,"-",TEXT(EDATE(TODAY(),INT(B4)),"yyyy-mm"))']]);
  sheet_(ss, S.LOG, ['시각', '계좌', '이전', '현재', '변동'], []);
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('onBalanceEdit').forSpreadsheet(ss).onEdit().create();
  ScriptApp.newTrigger('checkChanges').timeBased().everyHours(1).create();     // 가져오기 등 비편집 변경 감지
  ScriptApp.newTrigger('sendReport').timeBased().onMonthDay(1).atHour(9).create(); // 매월 1일 정기 보고
  ScriptApp.newTrigger('featureDailyCheck').timeBased().everyDays(1).atHour(9).create(); // 연말·잔고부족 점검(Features.gs)
  setupFeatures(); // 개선 기능 시트 생성(125·131·134·137·140·144·145)
  snapshot_();
}

function sheet_(ss, name, head, rows) {
  if (ss.getSheetByName(name)) return;
  const sh = ss.insertSheet(name);
  sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
  if (rows.length) rows.forEach((r, i) => sh.getRange(i + 2, 1, 1, r.length).setValues([r]));
  sh.setFrozenRows(1);
}

/** 잔고 셀(계좌!C) 편집 시 */
function onBalanceEdit(e) {
  const r = e && e.range;
  if (!r || r.getSheet().getName() !== S.ACC || r.getColumn() > 3 || r.getLastColumn() < 3 || r.getRow() < 2) return;
  r.getSheet().getRange(r.getRow(), 6, r.getNumRows()).setValue(new Date());
  checkChanges();
}

function balances_() {
  const v = SpreadsheetApp.getActive().getSheetByName(S.ACC).getDataRange().getValues().slice(1);
  return Object.fromEntries(v.filter(r => r[0]).map(r => [r[0], Number(r[2]) || 0]));
}
function snapshot_(b) { PropertiesService.getDocumentProperties().setProperty('snap', JSON.stringify(b || balances_())); }

function checkChanges() {
  const now = balances_(), prev = JSON.parse(PropertiesService.getDocumentProperties().getProperty('snap') || '{}');
  const log = SpreadsheetApp.getActive().getSheetByName(S.LOG), lines = [];
  Object.keys(now).forEach(k => {
    const d = now[k] - (prev[k] || 0);
    if (!d) return;
    log.appendRow([new Date(), k, prev[k] || 0, now[k], d]);
    lines.push(`${k} ${d > 0 ? '+' : ''}${won(d)} → ${won(now[k])}`);
  });
  snapshot_(now);
  if (lines.length) kakao_('[잔고 변동]\n' + lines.join('\n') + '\n' + summary_());
}

function summary_() {
  SpreadsheetApp.flush();
  const v = SpreadsheetApp.getActive().getSheetByName(S.SUM).getRange('B2:B5').getValues().flat();
  const total = Number(v[0]) || 0, monthly = Number(v[1]) || 0;
  if (monthly <= 0) return `총잔고 ${won(total)} / 월고정 0원\n고정지출을 입력하면 버틸 수 있는 기간을 계산해요`;
  const months = Math.floor(total / monthly * 10) / 10;
  const until = Utilities.formatDate(new Date(new Date().setMonth(new Date().getMonth() + Math.floor(months))), 'Asia/Seoul', 'yyyy-MM');
  return `총잔고 ${won(total)} / 월고정 ${won(monthly)}\n버틸 수 있는 기간 ${months}개월 (~${until})`;
}
function sendReport() {
  let extra = '';
  try { // 월간 보고 시 순자산 스냅샷(131)·비상금 상태(137) 함께 기록/안내
    const net = recordNetWorthSnapshot();
    extra += '\n순자산 ' + won(net.net) + (net.delta === null ? '' : ' (전월 대비 ' + (net.delta >= 0 ? '+' : '') + won(net.delta) + ')');
    const emg = refreshEmergency_();
    if (emg) extra += '\n비상금 ' + emg.status + ' (적정 ' + won(emg.target) + ')';
  } catch (e) { console.warn('feature report fail', e); }
  kakao_('[월간 자산 계획]\n' + summary_() + extra);
}

/* ---- 카카오 (중계 서버 경유) ---- */
function uid_() {
  const p = PropertiesService.getUserProperties();
  return p.getProperty('uid') || (p.setProperty('uid', Utilities.getUuid() + Utilities.getUuid()), p.getProperty('uid'));
}
function connectKakao() {
  const url = RELAY_URL + '?uid=' + uid_();
  SpreadsheetApp.getUi().showModalDialog(HtmlService.createHtmlOutput(
    `<p>아래 버튼으로 카카오 로그인 후 "나에게 보내기"에 동의하세요.</p><a href="${url}" target="_blank">카카오 연결하기</a>`).setHeight(120), '카카오 연결');
}
function kakao_(text) {
  const res = UrlFetchApp.fetch(RELAY_URL, { method: 'post', contentType: 'application/json',
    payload: JSON.stringify({ uid: uid_(), text: text.slice(0, 195), link: SITE_URL }), muteHttpExceptions: true });
  if (!/"ok":true/.test(res.getContentText())) console.warn('kakao fail', res.getContentText());
}
