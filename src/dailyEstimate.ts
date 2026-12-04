// 1日ごとの概算給与。
//
// 【これは「概算」です】
//   月の給与明細の金額とは一致しません。目安としてお使いください。
//   ずれる理由は次のとおりです。
//     ・手当・交通費・控除は入っていません（基本給と残業・深夜だけです）
//     ・みなし残業（固定残業代）は月で見るため、日ごとには反映できません
//     ・月60時間を超える残業の割増は月で判定するため、ここでは使っていません
//     ・1円未満の丸めを日ごとに行うため、月の合計と数円ずれます
//
// 【時給制の方だけに出します】
//   月給制は「月の給料」しかなく、1日あたりへの割り方が賃金規程で
//   決まっているため、こちらでは決められません。
//   日給制は出勤した日に日額がつく形で、時間に比例しません。
//   どちらも、計算の仕方が決まってから足します。

export type DailyEstimateInput = {
  /** 給与形態。'hourly' のときだけ金額を出します */
  wageType?: string | null;
  /** 時給（円） */
  hourlyWage?: number | null;
  /** その日の労働時間（分）。休憩を引いたあとの時間 */
  workedMinutes?: number | null;
  /** そのうち所定を超えた分（分） */
  overtimeMinutes?: number | null;
  /** そのうち深夜（22時〜5時）に当たる分（分） */
  nightMinutes?: number | null;
  /** 残業の割増率（既定 1.25） */
  overtimeRate?: number | null;
  /** 深夜の割増率（既定 0.25。深夜は上乗せ分だけ払うため） */
  nightRate?: number | null;
};

export type DailyEstimate = {
  /** 出せないときは null。画面では空欄にします */
  total: number | null;
  /** 内訳。確かめるときに使います */
  base: number;
  overtime: number;
  night: number;
  /** 出せない理由。出せたときは null */
  reason: string | null;
};

const ceilYen = (n: number) => Math.ceil(Math.round(n * 100) / 100);

/**
 * その日の概算給与を出します。
 *
 * 基本  = 所定内の時間 × 時給
 * 残業  = 残業の時間 × 時給 × 1.25
 * 深夜  = 深夜の時間 × 時給 × 0.25（上乗せ分）
 *
 * それぞれ1円未満を切り上げます（賃金規程で支給項目は切り上げ）。
 */
export function dailyEstimate({
  wageType,
  hourlyWage,
  workedMinutes,
  overtimeMinutes,
  nightMinutes,
  overtimeRate = 1.25,
  nightRate = 0.25,
}: DailyEstimateInput): DailyEstimate {
  const none = (reason: string): DailyEstimate =>
    ({ total: null, base: 0, overtime: 0, night: 0, reason });

  if (String(wageType || '') !== 'hourly') return none('時給制の方だけに出しています');

  const rate = Number(hourlyWage);
  if (!Number.isFinite(rate) || rate <= 0) return none('時給が登録されていません');

  const worked = Math.max(0, Number(workedMinutes) || 0);
  if (worked <= 0) return { total: null, base: 0, overtime: 0, night: 0, reason: null };

  const over = Math.min(worked, Math.max(0, Number(overtimeMinutes) || 0));
  const regular = Math.max(0, worked - over);
  const night = Math.min(worked, Math.max(0, Number(nightMinutes) || 0));

  const oRate = Number.isFinite(Number(overtimeRate)) ? Number(overtimeRate) : 1.25;
  const nRate = Number.isFinite(Number(nightRate)) ? Number(nightRate) : 0.25;

  const base = ceilYen((regular / 60) * rate);
  const overtime = over > 0 ? ceilYen((over / 60) * rate * oRate) : 0;
  const nightPay = night > 0 ? ceilYen((night / 60) * rate * nRate) : 0;

  return { total: base + overtime + nightPay, base, overtime, night: nightPay, reason: null };
}

/** 画面やExcelに出す文字。金額が無ければ空文字 */
export function dailyEstimateLabel(e: DailyEstimate | null | undefined): string {
  const v = e?.total;
  if (v == null) return '';
  return `${v.toLocaleString('ja-JP')}円`;
}

/** 月のぶんを足します（概算どうしの合計。明細の金額とは別物です） */
export function sumDailyEstimates(list: (DailyEstimate | null | undefined)[]): number | null {
  let any = false;
  let sum = 0;
  (list || []).forEach((e) => {
    if (e?.total == null) return;
    any = true;
    sum += e.total;
  });
  return any ? sum : null;
}
