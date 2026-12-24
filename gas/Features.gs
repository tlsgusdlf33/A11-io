/**
 * A11 개선 기능 7건 (2026-12-24 반영, 아이디어 125·131·134·137·140·144·145)
 * 125 연말 절세 마감 체크리스트 / 140 연말정산 카드 공제 / 144 고향사랑기부
 * 137 비상금 적정액 / 131 순자산 월간 스냅샷 / 134 고정지출 캘린더·잔고 부족 경고
 * 145 대출 금리인하요구권·대환 비교
 *
 * 주의: 세율·공제 숫자는 아래 상수 기준의 "추정"이다. 확정 세무 조언이 아니며,
 * 실제 적용 전 국세청·은행 등 공식 안내로 확인해야 한다.
 * 순수 계산 함수(calc*_, upcomingExpenses_)는 시트 API에 의존하지 않아 단위 테스트가 가능하다.
 */

/* ---- 규칙 상수 (기준: 2024~2025년 귀속 연말정산·고향사랑기부제 일반 규칙, 변경 시 여기만 수정) ---- */
const TAX_RULES = {
  CARD_THRESHOLD_RATE: 0.25,   // 신용카드 등 사용액 공제 문턱: 총급여의 25%
  CARD_CREDIT_RATE: 0.15,      // 신용카드 공제율 15%
  CARD_CHECK_CASH_RATE: 0.30,  // 체크카드·현금영수증 공제율 30%
  CARD_LIMIT_LOW_SALARY: 3000000,  // 총급여 7천만원 이하 공제 한도 300만원
  CARD_LIMIT_HIGH_SALARY: 2500000, // 총급여 7천만원 초과 공제 한도 250만원
  CARD_LIMIT_SALARY_LINE: 70000000,
  CARD_LIMIT_SALARY_RATE: 0.20,    // 한도는 총급여의 20%를 넘지 않음
  HOMETOWN_FULL_LIMIT: 100000,     // 고향사랑기부 10만원까지 전액 세액공제
  HOMETOWN_OVER_RATE: 0.165,       // 10만원 초과분 16.5% 세액공제
  HOMETOWN_GIFT_RATE: 0.30,        // 답례품은 기부액의 30% 한도
};
const FS = { TAX: '연말점검', EMG: '비상금', NET: '순자산기록', CAL: '지출캘린더', LOAN: '대출점검' };

const num_ = v => { const n = Number(String(v == null ? '' : v).replace(/[^\d.-]/g, '')); return isFinite(n) ? n : 0; };
const clamp0_ = n => Math.max(0, num_(n));

/* ================= 순수 계산 함수 ================= */

/** 140: 연말정산 카드 공제 추정. 문턱(총급여 25%)은 신용카드 사용분부터 차감하는 보수적 순서로 계산. */
function calcCardDeduction_(salary, credit, checkCash) {
  salary = clamp0_(salary); credit = clamp0_(credit); checkCash = clamp0_(checkCash);
  const R = TAX_RULES;
  const threshold = salary * R.CARD_THRESHOLD_RATE;
  const totalUsed = credit + checkCash;
  const overCredit = Math.max(0, credit - threshold);
  const restThreshold = Math.max(0, threshold - credit);
  const overCheckCash = Math.max(0, checkCash - restThreshold);
  const rawDeduction = overCredit * R.CARD_CREDIT_RATE + overCheckCash * R.CARD_CHECK_CASH_RATE;
  const limit = salary <= 0 ? 0
    : Math.min(salary <= R.CARD_LIMIT_SALARY_LINE ? R.CARD_LIMIT_LOW_SALARY : R.CARD_LIMIT_HIGH_SALARY,
               salary * R.CARD_LIMIT_SALARY_RATE);
  const deduction = Math.min(rawDeduction, limit);
  const remainToThreshold = Math.max(0, threshold - totalUsed);
  const roomLeft = Math.max(0, limit - deduction);
  // 12월 결제수단 추천(추정): 문턱 전이면 문턱까지는 어느 수단이든 공제 없음,
  // 문턱을 넘긴 뒤에는 공제율이 높은 체크카드·현금영수증이 유리하다.
  let advice;
  if (salary <= 0) advice = '총급여를 입력하면 추정해 드려요.';
  else if (roomLeft <= 0) advice = '공제 한도를 이미 채운 것으로 추정돼요. 추가 사용의 공제 효과는 없어요.';
  else if (remainToThreshold > 0) advice = '문턱까지 ' + won(remainToThreshold) + ' 남았어요. 문턱을 넘긴 뒤부터는 체크카드·현금영수증(30%)이 신용카드(15%)보다 유리해요(추정).';
  else advice = '문턱을 넘겼어요. 남은 공제 여유 ' + won(roomLeft) + '는 체크카드·현금영수증으로 약 ' + won(roomLeft / R.CARD_CHECK_CASH_RATE) + ' 더 쓰면 채워지는 것으로 추정돼요.';
  return { threshold, totalUsed, remainToThreshold, rawDeduction, limit, deduction, roomLeft, advice };
}

/** 144: 고향사랑기부 세액공제 + 답례품 실가치 비교(추정). */
function calcHometownDonation_(amount, giftValue) {
  amount = clamp0_(amount); giftValue = clamp0_(giftValue);
  const R = TAX_RULES;
  const taxCredit = Math.min(amount, R.HOMETOWN_FULL_LIMIT)
    + Math.max(0, amount - R.HOMETOWN_FULL_LIMIT) * R.HOMETOWN_OVER_RATE;
  const giftLimit = amount * R.HOMETOWN_GIFT_RATE;
  const giftApplied = Math.min(giftValue, giftLimit);
  const realCost = amount - taxCredit - giftApplied; // 음수면 혜택이 기부액보다 큼(추정)
  return { amount, taxCredit, giftLimit, giftApplied, realCost };
}

/** 137: 비상금 적정액 = 월 고정지출 × 목표 개월. 과잉 기준은 적정액의 120% 초과. */
function calcEmergencyFund_(monthlyFixed, targetMonths, parkingBalance) {
  monthlyFixed = clamp0_(monthlyFixed); targetMonths = clamp0_(targetMonths); parkingBalance = num_(parkingBalance);
  const target = monthlyFixed * targetMonths;
  const diff = parkingBalance - target;
  const monthsCovered = monthlyFixed > 0 ? Math.floor(parkingBalance / monthlyFixed * 10) / 10 : 0;
  let status;
  if (monthlyFixed <= 0 || targetMonths <= 0) status = '입력 필요(월 고정지출·목표 개월)';
  else if (diff < 0) status = '부족';
  else if (parkingBalance > target * 1.2) status = '과잉(다른 용도 검토)';
  else status = '적정';
  return { target, diff, monthsCovered, status };
}

/** 131: 순자산 스냅샷 계산. */
function calcNetWorth_(totalBalance, debt, prevNet) {
  totalBalance = num_(totalBalance); debt = clamp0_(debt);
  const net = totalBalance - debt;
  const hasPrev = prevNet !== null && prevNet !== undefined && prevNet !== '';
  const delta = hasPrev ? net - num_(prevNet) : null;
  const deltaRate = hasPrev && num_(prevNet) !== 0 ? delta / Math.abs(num_(prevNet)) : null;
  return { totalBalance, debt, net, delta, deltaRate };
}

/** 134: 고정지출 목록에서 fromDate 이후 days일 안의 예정 지출을 날짜순으로 생성. */
function upcomingExpenses_(expenses, fromDate, days) {
  const from = new Date(fromDate.getFullYear(), fromDate.getMonth(), fromDate.getDate());
  const until = new Date(from.getTime() + clamp0_(days) * 86400000);
  const out = [];
  (expenses || []).forEach(e => {
    const amount = clamp0_(e.amount), cycle = Math.max(1, Math.round(num_(e.cycleMonths)) || 1);
    const payDay = Math.min(31, Math.max(1, Math.round(num_(e.payDay)) || 1));
    if (amount <= 0) return;
    // 이번 달 결제일(말일 보정)부터 cycle개월 간격으로 전진
    let y = from.getFullYear(), m = from.getMonth();
    for (let i = 0; i < 40; i++) {
      const lastDay = new Date(y, m + 1, 0).getDate();
      const d = new Date(y, m, Math.min(payDay, lastDay));
      if (d > until) break;
      if (d >= from) out.push({ name: String(e.name || ''), date: d, amount, account: String(e.account || '') });
      m += cycle; y += Math.floor(m / 12); m = m % 12;
    }
  });
  out.sort((a, b) => a.date - b.date);
  let cum = 0;
  out.forEach(o => { cum += o.amount; o.cumulative = cum; });
  return out;
}

/** 145: 대환 비교(원리금균등 추정). fees=수수료+중도상환수수료 등 총비용. */
function monthlyPayment_(balance, annualRatePct, months) {
  balance = clamp0_(balance); months = Math.max(0, Math.round(num_(months)));
  const r = num_(annualRatePct) / 100 / 12;
  if (balance <= 0 || months <= 0) return 0;
  if (r <= 0) return balance / months;
  return balance * r / (1 - Math.pow(1 + r, -months));
}
function calcLoanRefinance_(balance, currentRatePct, months, newRatePct, fees) {
  const cur = monthlyPayment_(balance, currentRatePct, months);
  const next = monthlyPayment_(balance, newRatePct, months);
  const monthlySaving = cur - next;
  const totalSaving = monthlySaving * Math.max(0, Math.round(num_(months))) - clamp0_(fees);
  const breakEvenMonths = monthlySaving > 0 ? Math.ceil(clamp0_(fees) / monthlySaving) : null;
  return { currentMonthly: cur, newMonthly: next, monthlySaving, totalSaving, breakEvenMonths };
}

/** 145: 금리인하요구권 신청 검토 판단. 법정 수치 기준은 없고 은행별 심사라 "검토 가능" 수준으로만 표시. */
function loanRateCutCheck_(incomeChangePct, creditScoreChange, jobChanged) {
  const reasons = [];
  if (num_(incomeChangePct) > 0) reasons.push('소득 증가');
  if (num_(creditScoreChange) > 0) reasons.push('신용점수 상승');
  if (String(jobChanged || '').toUpperCase() === 'Y') reasons.push('직장·직위 변동');
  return {
    canApply: reasons.length > 0,
    reasons,
    message: reasons.length
      ? '신청 검토 가능(' + reasons.join(', ') + '). 은행 심사로 결정되며 거절 시 타행 대환 비교를 보세요.'
      : '소득·신용·직장 변동 근거가 약해요. 변동이 생기면 다시 점검하세요.',
  };
}

/** 125: 연말 체크리스트 기본 항목(마감은 대부분 12월 31일, 추정·확인 필요). */
const YEAR_END_CHECKLIST = [
  ['연금저축·IRP 납입 한도 확인', '12/31까지 납입분만 올해 공제(추정)'],
  ['고향사랑기부 여부 결정', '12/31까지 기부분만 올해 세액공제(추정)'],
  ['카드 사용액 문턱·한도 점검', '12월 결제수단 선택에 반영(추정)'],
  ['주택청약 납입 확인', '연간 납입 인정 한도 확인 필요'],
  ['의료비·기부금 영수증 챙기기', '연말정산 간소화에 안 뜨는 항목 확인'],
  ['월세 세액공제 서류 확인', '임대차계약·이체 내역 준비'],
  ['부양가족·인적공제 변동 확인', '소득 요건 등 확인 필요'],
];
function yearEndStatus_(today, doneCount, totalCount) {
  const end = new Date(today.getFullYear(), 11, 31);
  const base = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const daysLeft = Math.round((end - base) / 86400000);
  return { daysLeft, remaining: Math.max(0, (totalCount || 0) - (doneCount || 0)) };
}

/* ================= 시트 연동 ================= */

function ensureSheet_(name, rows) {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(name);
  if (sh) return sh; // 사용자 입력 보존: 있으면 건드리지 않음
  sh = ss.insertSheet(name);
  rows.forEach((r, i) => sh.getRange(i + 1, 1, 1, r.length).setValues([r]));
  sh.getRange(1, 1, 1, rows[0].length).setFontWeight('bold');
  sh.setFrozenRows(1);
  return sh;
}
function labelRow_(sh, label) {
  const v = sh.getDataRange().getValues();
  for (let i = 0; i < v.length; i++) if (String(v[i][0]).trim() === label) return i + 1;
  return 0;
}
function getInput_(sh, label, fallback) {
  const r = labelRow_(sh, label);
  return r ? sh.getRange(r, 2).getValue() : fallback;
}
function setResult_(sh, label, value) {
  const r = labelRow_(sh, label);
  if (r) sh.getRange(r, 2).setValue(value);
}
function totalBalance_() {
  const v = SpreadsheetApp.getActive().getSheetByName(S.ACC).getDataRange().getValues().slice(1);
  return v.reduce((s, r) => s + (r[0] ? num_(r[2]) : 0), 0);
}
function monthlyFixed_() {
  const sh = SpreadsheetApp.getActive().getSheetByName(S.EXP);
  if (!sh) return 0;
  return sh.getDataRange().getValues().slice(1)
    .reduce((s, r) => s + (r[0] ? clamp0_(r[1]) / Math.max(1, num_(r[2]) || 1) : 0), 0);
}

/** 메뉴 ③: 기능 시트 5개 생성(기존 시트·입력은 보존). 초기 설정(setup)에서도 호출됨. */
function setupFeatures() {
  ensureSheet_(FS.TAX, [
    ['항목', '값', '설명 (추정 계산, 공식 안내 확인 필요)'],
    ['총급여(원)', 50000000, '연간 총급여. 카드 공제 문턱·한도 계산용'],
    ['신용카드 사용액(원)', 10000000, '올해 누적 사용액'],
    ['체크카드·현금영수증 사용액(원)', 3000000, '올해 누적 사용액'],
    ['고향사랑기부액(원)', 100000, '올해 기부했거나 할 금액'],
    ['답례품 실가치(원)', 30000, '받을 답례품의 체감 가치(기부액 30% 한도)'],
    ['— 결과 (메뉴에서 갱신) —', '', ''],
    ['카드공제 문턱(총급여 25%)', '', ''],
    ['문턱까지 남은 금액', '', ''],
    ['예상 카드 소득공제액', '', '추정'],
    ['카드공제 한도', '', '추정'],
    ['남은 공제 여유', '', '추정'],
    ['12월 결제수단 추천', '', '추정'],
    ['고향사랑 세액공제 예상', '', '추정'],
    ['답례품 한도(기부액 30%)', '', ''],
    ['기부 실부담(추정)', '', '기부액-세액공제-답례품 가치'],
    ['연말 마감까지 남은 일수', '', '12월 31일 기준'],
    ['체크리스트 미완료 수', '', ''],
    ['연말 체크리스트', '완료(Y/N)', '마감·설명'],
  ].concat(YEAR_END_CHECKLIST.map(c => [c[0], 'N', c[1]])));
  ensureSheet_(FS.EMG, [
    ['항목', '값', '설명'],
    ['목표 개월수', 6, '비상금으로 몇 개월치 고정지출을 둘지'],
    ['파킹통장 계좌명', '비상금통장', '계좌 시트의 계좌명과 글자까지 같아야 연결됨'],
    ['— 결과 (메뉴에서 갱신) —', '', ''],
    ['월 고정지출', '', '고정지출 시트에서 자동 계산'],
    ['적정 비상금', '', '월 고정지출 × 목표 개월수'],
    ['파킹통장 잔액', '', '계좌 시트에서 자동 조회'],
    ['부족/과잉 금액', '', '양수=여유, 음수=부족'],
    ['상태', '', '부족/적정/과잉(적정액 120% 초과)'],
    ['현재 몇 개월분', '', ''],
  ]);
  ensureSheet_(FS.NET, [['월', '총잔고', '부채', '순자산', '전월 대비', '증감률']]);
  ensureSheet_(FS.CAL, [['기준일', '', '메뉴에서 갱신하면 향후 30일 예정 지출이 아래에 생성됩니다'],
    ['향후 30일 지출 합계', '', ''], ['총잔고', '', ''], ['잔고 부족 여부', '', ''],
    ['예정일', '항목', '금액', '출금계좌', '누적 합계']]);
  ensureSheet_(FS.LOAN, [
    ['항목', '값', '설명 (추정 계산, 은행 심사·조건 확인 필요)'],
    ['대출잔액(원)', 100000000, '현재 남은 원금'],
    ['현재 연이율(%)', 4.5, ''],
    ['남은 기간(개월)', 240, ''],
    ['타행 연이율(%)', 3.9, '대환 비교용'],
    ['대환 비용(원)', 500000, '수수료+중도상환수수료 등 합계'],
    ['소득 변동률(%)', 0, '대출 실행 이후 소득 증가율'],
    ['신용점수 변동(점)', 0, '대출 실행 이후 변동'],
    ['직장·직위 변동(Y/N)', 'N', '이직·승진 등'],
    ['— 결과 (메뉴에서 갱신) —', '', ''],
    ['금리인하요구권 판단', '', '은행 심사로 결정(추정)'],
    ['현재 월상환액(추정)', '', '원리금균등 가정'],
    ['타행 월상환액(추정)', '', '원리금균등 가정'],
    ['월 절감액(추정)', '', ''],
    ['총비용 절감(추정)', '', '남은 기간 절감액-대환 비용'],
    ['손익분기(개월)', '', '대환 비용 회수까지'],
    ['서류 체크리스트', '준비(Y/N)', '은행마다 다름, 확인 필요'],
    ['소득 증빙(원천징수영수증 등)', 'N', ''],
    ['재직·직위 증빙', 'N', '해당 시'],
    ['신용점수 변동 자료', 'N', '해당 시'],
    ['기존 대출 상환 내역', 'N', '대환 심사 시'],
  ]);
  refreshTaxSheet_(); refreshEmergency_(); refreshLoan_(); refreshCalendar_();
}

/** 125·140·144 갱신 */
function refreshTaxSheet_() {
  const sh = SpreadsheetApp.getActive().getSheetByName(FS.TAX);
  if (!sh) return null;
  const card = calcCardDeduction_(getInput_(sh, '총급여(원)', 0),
    getInput_(sh, '신용카드 사용액(원)', 0), getInput_(sh, '체크카드·현금영수증 사용액(원)', 0));
  const home = calcHometownDonation_(getInput_(sh, '고향사랑기부액(원)', 0), getInput_(sh, '답례품 실가치(원)', 0));
  const headRow = labelRow_(sh, '연말 체크리스트');
  let done = 0, total = 0;
  if (headRow) {
    const v = sh.getDataRange().getValues();
    for (let i = headRow; i < v.length && v[i][0]; i++) {
      total++; if (String(v[i][1]).toUpperCase() === 'Y') done++;
    }
  }
  const ye = yearEndStatus_(new Date(), done, total);
  setResult_(sh, '카드공제 문턱(총급여 25%)', Math.round(card.threshold));
  setResult_(sh, '문턱까지 남은 금액', Math.round(card.remainToThreshold));
  setResult_(sh, '예상 카드 소득공제액', Math.round(card.deduction));
  setResult_(sh, '카드공제 한도', Math.round(card.limit));
  setResult_(sh, '남은 공제 여유', Math.round(card.roomLeft));
  setResult_(sh, '12월 결제수단 추천', card.advice);
  setResult_(sh, '고향사랑 세액공제 예상', Math.round(home.taxCredit));
  setResult_(sh, '답례품 한도(기부액 30%)', Math.round(home.giftLimit));
  setResult_(sh, '기부 실부담(추정)', Math.round(home.realCost));
  setResult_(sh, '연말 마감까지 남은 일수', ye.daysLeft);
  setResult_(sh, '체크리스트 미완료 수', ye.remaining);
  return { card, home, ye };
}

/** 137 갱신. 반환값은 월간 보고·알림 문구용. */
function refreshEmergency_() {
  const sh = SpreadsheetApp.getActive().getSheetByName(FS.EMG);
  if (!sh) return null;
  const accName = String(getInput_(sh, '파킹통장 계좌명', '') || '');
  const acc = SpreadsheetApp.getActive().getSheetByName(S.ACC).getDataRange().getValues().slice(1);
  const row = acc.filter(r => String(r[0]) === accName)[0];
  const parking = row ? num_(row[2]) : 0;
  const r = calcEmergencyFund_(monthlyFixed_(), getInput_(sh, '목표 개월수', 0), parking);
  setResult_(sh, '월 고정지출', Math.round(monthlyFixed_()));
  setResult_(sh, '적정 비상금', Math.round(r.target));
  setResult_(sh, '파킹통장 잔액', Math.round(parking));
  setResult_(sh, '부족/과잉 금액', Math.round(r.diff));
  setResult_(sh, '상태', row ? r.status : '계좌명 확인 필요(계좌 시트에 없음)');
  setResult_(sh, '현재 몇 개월분', r.monthsCovered);
  return r;
}

/** 134 갱신: 향후 30일 예정 지출 표 + 잔고 부족 여부. */
function refreshCalendar_() {
  const ss = SpreadsheetApp.getActive();
  const sh = ss.getSheetByName(FS.CAL);
  if (!sh) return null;
  const exp = ss.getSheetByName(S.EXP).getDataRange().getValues().slice(1)
    .filter(r => r[0]).map(r => ({ name: r[0], amount: r[1], cycleMonths: r[2], payDay: r[3], account: r[4] }));
  const list = upcomingExpenses_(exp, new Date(), 30);
  const total30 = list.reduce((s, o) => s + o.amount, 0);
  const bal = totalBalance_();
  const short = total30 > bal;
  setResult_(sh, '기준일', Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd'));
  setResult_(sh, '향후 30일 지출 합계', Math.round(total30));
  setResult_(sh, '총잔고', Math.round(bal));
  setResult_(sh, '잔고 부족 여부', short ? '부족 경고: ' + won(total30 - bal) + ' 모자람' : '부족 없음');
  const headRow = labelRow_(sh, '예정일');
  if (headRow) {
    const last = sh.getLastRow();
    if (last > headRow) sh.getRange(headRow + 1, 1, last - headRow, 5).clearContent();
    if (list.length) sh.getRange(headRow + 1, 1, list.length, 5).setValues(list.map(o => [
      Utilities.formatDate(o.date, 'Asia/Seoul', 'yyyy-MM-dd'), o.name, Math.round(o.amount), o.account, Math.round(o.cumulative)]));
  }
  return { list, total30, bal, short };
}

/** 145 갱신 */
function refreshLoan_() {
  const sh = SpreadsheetApp.getActive().getSheetByName(FS.LOAN);
  if (!sh) return null;
  const check = loanRateCutCheck_(getInput_(sh, '소득 변동률(%)', 0),
    getInput_(sh, '신용점수 변동(점)', 0), getInput_(sh, '직장·직위 변동(Y/N)', 'N'));
  const refi = calcLoanRefinance_(getInput_(sh, '대출잔액(원)', 0), getInput_(sh, '현재 연이율(%)', 0),
    getInput_(sh, '남은 기간(개월)', 0), getInput_(sh, '타행 연이율(%)', 0), getInput_(sh, '대환 비용(원)', 0));
  setResult_(sh, '금리인하요구권 판단', check.message);
  setResult_(sh, '현재 월상환액(추정)', Math.round(refi.currentMonthly));
  setResult_(sh, '타행 월상환액(추정)', Math.round(refi.newMonthly));
  setResult_(sh, '월 절감액(추정)', Math.round(refi.monthlySaving));
  setResult_(sh, '총비용 절감(추정)', Math.round(refi.totalSaving));
  setResult_(sh, '손익분기(개월)', refi.breakEvenMonths === null ? '절감 없음' : refi.breakEvenMonths);
  return { check, refi };
}

/** 131: 이번 달 순자산 스냅샷 기록(같은 달이면 갱신). debt 미지정 시 직전 기록 부채 유지. */
function recordNetWorthSnapshot(debt) {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(FS.NET);
  if (!sh) { setupFeatures(); sh = ss.getSheetByName(FS.NET); }
  const month = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM');
  const v = sh.getDataRange().getValues();
  let rowIdx = 0, prevNet = null, lastDebt = 0;
  for (let i = 1; i < v.length; i++) {
    if (!v[i][0]) continue;
    lastDebt = num_(v[i][2]);
    if (String(v[i][0]) === month) rowIdx = i + 1;
    else prevNet = num_(v[i][3]);
  }
  const r = calcNetWorth_(totalBalance_(), debt === undefined ? lastDebt : debt, prevNet);
  const row = [month, Math.round(r.totalBalance), Math.round(r.debt), Math.round(r.net),
    r.delta === null ? '' : Math.round(r.delta),
    r.deltaRate === null ? '' : Math.round(r.deltaRate * 1000) / 10 + '%'];
  if (rowIdx) sh.getRange(rowIdx, 1, 1, 6).setValues([row]);
  else sh.appendRow(row);
  return r;
}
function recordNetWorthWithPrompt() {
  const ui = SpreadsheetApp.getUi();
  const res = ui.prompt('순자산 스냅샷', '현재 부채 합계(원)를 입력하세요. 비우면 직전 기록을 유지합니다.', ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  const text = res.getResponseText().trim();
  const r = recordNetWorthSnapshot(text === '' ? undefined : num_(text));
  ui.alert('순자산 ' + won(r.net) + (r.delta === null ? '' : ' (전월 대비 ' + (r.delta >= 0 ? '+' : '') + won(r.delta) + ')'));
}

/** 메뉴용 일괄 갱신 */
function refreshAllFeatures() {
  setupFeatures(); // 시트 없으면 만들고, 있으면 입력 보존한 채 결과만 갱신
  SpreadsheetApp.getUi().alert('연말점검·비상금·지출캘린더·대출점검 결과를 갱신했어요. (추정 계산)');
}

/**
 * 매일 점검 트리거(setup에서 등록):
 * - 12월 1·15·25·30일: 연말 체크리스트 미완료 알림(125)
 * - 월요일: 향후 30일 지출이 총잔고를 넘으면 부족 경고(134)
 */
function featureDailyCheck() {
  const now = new Date();
  if (now.getMonth() === 11 && [1, 15, 25, 30].indexOf(now.getDate()) >= 0) {
    const r = refreshTaxSheet_();
    if (r && r.ye.remaining > 0) {
      kakao_('[연말 점검] 마감까지 ' + r.ye.daysLeft + '일, 체크리스트 ' + r.ye.remaining + '개 남았어요.\n' + r.card.advice);
    }
  }
  if (now.getDay() === 1) {
    const c = refreshCalendar_();
    if (c && c.short) kakao_('[잔고 부족 경고] 향후 30일 고정지출 ' + won(c.total30) + ' > 총잔고 ' + won(c.bal));
  }
}
