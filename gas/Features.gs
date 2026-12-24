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

/* ---- 규칙 상수 (기준: 조세특례제한법 제126조의2 신용카드 등 사용금액 소득공제 일반 규칙.
 * 2025년 사용분과 2026년 사용분(자녀 한도·추가한도 합계 방식 변경)을 구분한다.
 * 법령 개정·세부 요건에 따라 달라질 수 있어 "추정"이며, 변경 시 여기만 수정) ---- */
const TAX_RULES = {
  CARD_THRESHOLD_RATE: 0.25,   // 문턱: 총급여의 25% 초과분부터 공제
  CARD_CREDIT_RATE: 0.15,      // 신용카드 15%
  CARD_DEBIT_CASH_RATE: 0.30,  // 체크카드·현금영수증 30% (한도는 따로 없고 하나의 한도를 공유)
  CARD_CULTURE_RATE: 0.30,     // 문화체육(도서·공연·영화·수영장·헬스장 등) 30%, 총급여 7천만원 이하만 별도 구분
  CARD_CULTURE_HIGH_RATE: 0.15,// 총급여 7천만원 초과 시 문화체육은 별도 구분 없이 일반 사용분으로 추정(보수적 15%)
  CARD_MARKET_RATE: 0.40,      // 전통시장 40%
  CARD_TRANSIT_RATE: 0.40,     // 대중교통 40%
  CARD_LIMIT_SALARY_LINE: 70000000,
  CARD_LIMIT_SALARY_RATE: 0.20,// 기본한도는 총급여의 20%를 넘지 않음
  // 기본한도 [자녀등 0명, 1명, 2명 이상]. 자녀 한도 확대는 2026년 사용분부터 적용되는 것으로 반영(추정).
  CARD_BASE_LIMIT_2025: { low: [3000000, 3000000, 3000000], high: [2500000, 2500000, 2500000] },
  CARD_BASE_LIMIT_2026: { low: [3000000, 3500000, 4000000], high: [2500000, 2750000, 3000000] },
  // 추가한도: 기본한도 초과분 중 전통시장·대중교통(+7천만원 이하는 문화체육) 공제분만큼 추가 인정.
  // 2025년 사용분은 항목별 각 100만원, 2026년 사용분부터 합계 300만원(7천만원 초과 200만원)으로 반영(추정).
  CARD_EXTRA_PER_ITEM_2025: 1000000,
  CARD_EXTRA_TOTAL_2026_LOW: 3000000,
  CARD_EXTRA_TOTAL_2026_HIGH: 2000000,
  HOMETOWN_FULL_LIMIT: 100000,     // 고향사랑기부 10만원까지 전액 세액공제
  HOMETOWN_OVER_RATE: 0.165,       // 10만원 초과분 16.5% 세액공제
  HOMETOWN_GIFT_RATE: 0.30,        // 답례품은 기부액의 30% 한도
};
const FS = { TAX: '연말점검', EMG: '비상금', NET: '순자산기록', CAL: '지출캘린더', LOAN: '대출점검' };

const num_ = v => { const n = Number(String(v == null ? '' : v).replace(/[^\d.-]/g, '')); return isFinite(n) ? n : 0; };
const clamp0_ = n => Math.max(0, num_(n));

/* ================= 순수 계산 함수 ================= */

/** 140: 연말정산 카드 공제 추정(추가한도·자녀 한도 포함).
 * 입력 객체: {salary, credit, debit, cash, market, transit, culture, children, year}
 * 각 사용액은 중복 없이 구분해 입력한다고 가정한다(전통시장·대중교통·문화체육은 해당 항목에만,
 * 나머지 일반 사용액을 신용/체크/현금에). 문턱(총급여 25%)은 공제율이 낮은 순서
 * (신용 15% → 체크·현금 30% → 문화체육 30% → 전통시장·대중교통 40%)로 먼저 채우는 것으로 배분한다.
 * 구버전 호출 calcCardDeduction_(salary, credit, checkCash)도 호환된다. */
function calcCardDeduction_(input, creditArg, checkCashArg) {
  const inp = (input && typeof input === 'object') ? input
    : { salary: input, credit: creditArg, debit: checkCashArg };
  const R = TAX_RULES;
  const salary = clamp0_(inp.salary);
  const year = Math.round(num_(inp.year)) >= 2026 ? 2026 : 2025;
  const children = Math.min(2, Math.max(0, Math.round(num_(inp.children))));
  const lowSalary = salary <= R.CARD_LIMIT_SALARY_LINE;
  const cats = [
    { key: 'credit',  label: '신용카드',   used: clamp0_(inp.credit),  rate: R.CARD_CREDIT_RATE, extra: false },
    { key: 'debit',   label: '체크카드',   used: clamp0_(inp.debit),   rate: R.CARD_DEBIT_CASH_RATE, extra: false },
    { key: 'cash',    label: '현금영수증', used: clamp0_(inp.cash),    rate: R.CARD_DEBIT_CASH_RATE, extra: false },
    { key: 'culture', label: '문화체육',   used: clamp0_(inp.culture),
      rate: lowSalary ? R.CARD_CULTURE_RATE : R.CARD_CULTURE_HIGH_RATE, extra: lowSalary },
    { key: 'market',  label: '전통시장',   used: clamp0_(inp.market),  rate: R.CARD_MARKET_RATE, extra: true },
    { key: 'transit', label: '대중교통',   used: clamp0_(inp.transit), rate: R.CARD_TRANSIT_RATE, extra: true },
  ];
  const threshold = salary * R.CARD_THRESHOLD_RATE;
  const totalUsed = cats.reduce((a, c) => a + c.used, 0);
  let rest = threshold;
  cats.forEach(c => {
    const inThreshold = Math.min(c.used, rest);
    rest -= inThreshold;
    c.overUsed = c.used - inThreshold;          // 문턱 초과분
    c.contribution = c.overUsed * c.rate;       // 항목별 공제 기여
  });
  const rawDeduction = cats.reduce((a, c) => a + c.contribution, 0);
  const baseTable = year >= 2026 ? R.CARD_BASE_LIMIT_2026 : R.CARD_BASE_LIMIT_2025;
  const baseLimit = salary <= 0 ? 0
    : Math.min((lowSalary ? baseTable.low : baseTable.high)[children], salary * R.CARD_LIMIT_SALARY_RATE);
  // 추가한도
  const extraCats = cats.filter(c => c.extra);
  const extraCap = year >= 2026
    ? (lowSalary ? R.CARD_EXTRA_TOTAL_2026_LOW : R.CARD_EXTRA_TOTAL_2026_HIGH)
    : extraCats.length * R.CARD_EXTRA_PER_ITEM_2025;
  const extraEligible = year >= 2026
    ? extraCats.reduce((a, c) => a + c.contribution, 0)
    : extraCats.reduce((a, c) => a + Math.min(c.contribution, R.CARD_EXTRA_PER_ITEM_2025), 0);
  const excessOverBase = Math.max(0, rawDeduction - baseLimit);
  const extraUsed = Math.min(excessOverBase, extraEligible, extraCap);
  const extraRoom = Math.max(0, extraCap - extraUsed); // 전통시장·대중교통 등으로 더 채울 수 있는 추가한도 잔여
  const deduction = Math.min(rawDeduction, baseLimit + extraUsed);
  const remainToThreshold = Math.max(0, threshold - totalUsed);
  const baseRoom = Math.max(0, baseLimit - deduction); // 기본한도까지 남은 공제액
  const roomLeft = baseRoom; // 구버전 호환
  // 남은 한도를 채우는 데 필요한 추가 사용액(문턱 미달이면 문턱까지 금액 포함, 추정)
  const needDebitCash = baseRoom > 0 ? remainToThreshold + baseRoom / R.CARD_DEBIT_CASH_RATE : 0;
  const needCredit = baseRoom > 0 ? remainToThreshold + baseRoom / R.CARD_CREDIT_RATE : 0;
  const totalRoom = baseRoom + extraRoom;
  const needMarketTransit = totalRoom > 0 ? remainToThreshold + totalRoom / R.CARD_MARKET_RATE : 0;
  let advice;
  if (salary <= 0) advice = '총급여를 입력하면 추정해 드려요.';
  else if (totalRoom <= 0) advice = '기본한도와 추가한도를 모두 채운 것으로 추정돼요. 추가 사용의 공제 효과는 없어요.';
  else if (remainToThreshold > 0) advice = '문턱까지 ' + won(remainToThreshold) + ' 남았어요. 문턱까지는 어느 수단이든 공제가 없고, 넘긴 뒤부터는 체크카드·현금영수증(30%), 전통시장·대중교통(40%)이 신용카드(15%)보다 유리해요(추정).';
  else if (baseRoom > 0) advice = '문턱을 넘겼어요. 기본한도까지 남은 공제 ' + won(baseRoom) + '는 체크카드·현금영수증으로 약 ' + won(needDebitCash) + ', 신용카드로는 약 ' + won(needCredit) + ' 더 쓰면 채워지는 것으로 추정돼요. 전통시장·대중교통(40%)은 추가한도까지 노릴 수 있어요.';
  else advice = '기본한도는 채웠어요. 추가한도 잔여 ' + won(extraRoom) + '는 전통시장·대중교통' + (lowSalary ? '·문화체육' : '') + ' 사용으로만 채울 수 있어요(추정).';
  const byKey = {};
  cats.forEach(c => { byKey[c.key] = c; });
  return { year, children, threshold, totalUsed, remainToThreshold, categories: cats, byKey,
    rawDeduction, baseLimit, limit: baseLimit, extraCap, extraEligible, extraUsed, extraRoom,
    deduction, baseRoom, roomLeft, totalRoom, needDebitCash, needCredit, needMarketTransit, advice };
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
    // 기준월(anchorMonth, 1~12)이 있으면 그 달을 기점으로 cycle개월 간격(연납 보험 등).
    // 없으면 이번 달 기점(주기 2개월 이상이면 실제 결제월과 어긋날 수 있음).
    const anchor = Math.round(num_(e.anchorMonth));
    let y = from.getFullYear(), m = from.getMonth();
    if (anchor >= 1 && anchor <= 12) {
      m = anchor - 1;
      while (new Date(y, m + cycle, 1) <= from) { m += cycle; y += Math.floor(m / 12); m = m % 12; }
      while (new Date(y, m, 1) > from) { m -= cycle; y += Math.floor(m / 12); m = ((m % 12) + 12) % 12; }
    }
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
  const accSh = SpreadsheetApp.getActive().getSheetByName(S.ACC);
  if (!accSh) return 0;
  const v = accSh.getDataRange().getValues().slice(1);
  return v.reduce((s, r) => s + (r[0] ? num_(r[2]) : 0), 0);
}
function monthlyFixed_() {
  const sh = SpreadsheetApp.getActive().getSheetByName(S.EXP);
  if (!sh) return 0;
  return sh.getDataRange().getValues().slice(1)
    .reduce((s, r) => s + (r[0] ? clamp0_(r[1]) / Math.max(1, num_(r[2]) || 1) : 0), 0);
}


/** 기존 연말점검 시트에 140 확장 입력·결과 행이 없으면 체크리스트 앞에 추가한다.
 * 기존 입력값은 덮어쓰지 않는다. 구버전 '체크카드·현금영수증 사용액' 행은 그대로 둔다. */
const TAX_EXTRA_ROWS = [
  ['체크카드 사용액(원)', 0, '올해 누적 사용액(공제율 30%, 현금영수증과 한도 공유)'],
  ['현금영수증 사용액(원)', 0, '올해 누적 사용액(공제율 30%, 체크카드와 한도 공유)'],
  ['전통시장 사용액(원)', 0, '공제율 40%, 추가한도 대상. 다른 항목과 중복 제외'],
  ['대중교통 사용액(원)', 0, '공제율 40%, 추가한도 대상. 다른 항목과 중복 제외'],
  ['문화체육 사용액(원)', 0, '도서·공연·영화·수영장·헬스장 등. 총급여 7천만원 이하만 30%·추가한도(추정)'],
  ['자녀등 수(명)', 0, '0, 1, 2 이상은 2로 입력. 2026년 사용분부터 한도 확대(추정)'],
  ['사용연도', 2026, '2025 또는 2026. 연도별 한도·추가한도 규칙 적용(추정)'],
  ['항목별 공제 기여', '', '문턱 초과분×공제율(추정)'],
  ['카드공제 기본한도', '', '자녀등 수·사용연도 반영(추정)'],
  ['기본한도까지 남은 공제액', '', '추정'],
  ['추가한도 사용액', '', '전통시장·대중교통 등(추정)'],
  ['추가한도 한도', '', '추정'],
  ['추가한도 잔여', '', '추정'],
  ['한도 채우는 추가 사용액(체크·현금)', '', '기본한도 기준(추정)'],
  ['한도 채우는 추가 사용액(신용)', '', '기본한도 기준(추정)'],
  ['한도 채우는 추가 사용액(전통시장·대중교통)', '', '기본+추가한도 기준(추정)'],
];
function ensureTaxRows_() {
  const sh = SpreadsheetApp.getActive().getSheetByName(FS.TAX);
  if (!sh) return;
  TAX_EXTRA_ROWS.forEach(row => {
    if (labelRow_(sh, row[0])) return; // 이미 있으면 입력 보존
    const head = labelRow_(sh, '연말 체크리스트');
    if (head) {
      sh.insertRowsBefore(head, 1);
      sh.getRange(head, 1, 1, row.length).setValues([row]);
    } else {
      sh.appendRow(row);
    }
  });
}

/** 메뉴 ③: 기능 시트 5개 생성(기존 시트·입력은 보존). 초기 설정(setup)에서도 호출됨. */
function setupFeatures() {
  ensureSheet_(FS.TAX, [
    ['항목', '값', '설명 (추정 계산, 공식 안내 확인 필요)'],
    ['총급여(원)', 50000000, '연간 총급여. 카드 공제 문턱·한도 계산용'],
    ['신용카드 사용액(원)', 10000000, '올해 누적. 전통시장·대중교통·문화체육분은 아래 항목에만 넣고 중복 제외'],
    ['체크카드 사용액(원)', 2000000, '올해 누적 사용액(공제율 30%, 현금영수증과 한도 공유)'],
    ['현금영수증 사용액(원)', 1000000, '올해 누적 사용액(공제율 30%, 체크카드와 한도 공유)'],
    ['전통시장 사용액(원)', 0, '공제율 40%, 추가한도 대상'],
    ['대중교통 사용액(원)', 0, '공제율 40%, 추가한도 대상'],
    ['문화체육 사용액(원)', 0, '도서·공연·영화·수영장·헬스장 등. 총급여 7천만원 이하만 30%·추가한도(추정)'],
    ['자녀등 수(명)', 0, '0, 1, 2 이상은 2로 입력. 2026년 사용분부터 한도 확대(추정)'],
    ['사용연도', 2026, '2025 또는 2026. 연도별 한도·추가한도 규칙 적용(추정)'],
    ['고향사랑기부액(원)', 100000, '올해 기부했거나 할 금액'],
    ['답례품 실가치(원)', 30000, '받을 답례품의 체감 가치(기부액 30% 한도)'],
    ['— 결과 (메뉴에서 갱신) —', '', ''],
    ['카드공제 문턱(총급여 25%)', '', ''],
    ['문턱까지 남은 금액', '', ''],
    ['예상 카드 소득공제액', '', '추정'],
    ['항목별 공제 기여', '', '문턱 초과분×공제율(추정)'],
    ['카드공제 기본한도', '', '자녀등 수·사용연도 반영(추정)'],
    ['기본한도까지 남은 공제액', '', '추정'],
    ['추가한도 사용액', '', '전통시장·대중교통 등(추정)'],
    ['추가한도 한도', '', '추정'],
    ['추가한도 잔여', '', '추정'],
    ['한도 채우는 추가 사용액(체크·현금)', '', '기본한도 기준(추정)'],
    ['한도 채우는 추가 사용액(신용)', '', '기본한도 기준(추정)'],
    ['한도 채우는 추가 사용액(전통시장·대중교통)', '', '기본+추가한도 기준(추정)'],
    ['카드공제 한도', '', '기본한도와 동일(구버전 호환)'],
    ['남은 공제 여유', '', '기본한도까지 남은 공제액(구버전 호환)'],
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
  ensureTaxRows_();
  refreshTaxSheet_(); refreshEmergency_(); refreshLoan_(); refreshCalendar_();
}

/** 125·140·144 갱신 */
function refreshTaxSheet_() {
  const sh = SpreadsheetApp.getActive().getSheetByName(FS.TAX);
  if (!sh) return null;
  ensureTaxRows_();
  let debit = num_(getInput_(sh, '체크카드 사용액(원)', 0));
  const cash = num_(getInput_(sh, '현금영수증 사용액(원)', 0));
  // 구버전 합산 행에만 입력이 있으면 그 값을 체크카드 사용액으로 이어받는다(입력 보존).
  if (debit + cash <= 0) debit = num_(getInput_(sh, '체크카드·현금영수증 사용액(원)', 0));
  const card = calcCardDeduction_({
    salary: getInput_(sh, '총급여(원)', 0),
    credit: getInput_(sh, '신용카드 사용액(원)', 0),
    debit, cash,
    market: getInput_(sh, '전통시장 사용액(원)', 0),
    transit: getInput_(sh, '대중교통 사용액(원)', 0),
    culture: getInput_(sh, '문화체육 사용액(원)', 0),
    children: getInput_(sh, '자녀등 수(명)', 0),
    year: getInput_(sh, '사용연도', 2026),
  });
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
  setResult_(sh, '항목별 공제 기여', card.categories
    .map(c => c.label + ' ' + won(c.contribution)).join(' / '));
  setResult_(sh, '카드공제 기본한도', Math.round(card.baseLimit));
  setResult_(sh, '기본한도까지 남은 공제액', Math.round(card.baseRoom));
  setResult_(sh, '추가한도 사용액', Math.round(card.extraUsed));
  setResult_(sh, '추가한도 한도', Math.round(card.extraCap));
  setResult_(sh, '추가한도 잔여', Math.round(card.extraRoom));
  setResult_(sh, '한도 채우는 추가 사용액(체크·현금)', Math.round(card.needDebitCash));
  setResult_(sh, '한도 채우는 추가 사용액(신용)', Math.round(card.needCredit));
  setResult_(sh, '한도 채우는 추가 사용액(전통시장·대중교통)', Math.round(card.needMarketTransit));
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
  const accSh = SpreadsheetApp.getActive().getSheetByName(S.ACC);
  const acc = accSh ? accSh.getDataRange().getValues().slice(1) : [];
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
  const expSh = ss.getSheetByName(S.EXP);
  const exp = (expSh ? expSh.getDataRange().getValues().slice(1) : [])
    .filter(r => r[0]).map(r => ({ name: r[0], amount: r[1], cycleMonths: r[2], payDay: r[3], account: r[4], anchorMonth: r[6] }));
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
    // 시트가 '2026-12'를 날짜로 바꿔 저장했을 수 있어 Date/문자열 모두 yyyy-MM으로 정규화
    const cellMonth = v[i][0] instanceof Date
      ? Utilities.formatDate(v[i][0], 'Asia/Seoul', 'yyyy-MM')
      : String(v[i][0]).trim().slice(0, 7);
    if (cellMonth === month) rowIdx = i + 1;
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
      notify_('[연말 점검] 마감까지 ' + r.ye.daysLeft + '일, 체크리스트 ' + r.ye.remaining + '개 남았어요.\n' + r.card.advice);
    }
  }
  if (now.getDay() === 1) {
    const c = refreshCalendar_();
    if (c && c.short) notify_('[잔고 부족 경고] 향후 30일 고정지출 ' + won(c.total30) + ' > 총잔고 ' + won(c.bal));
  }
}
