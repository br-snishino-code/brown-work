// 月60時間を超えた時間外労働を、割増率の違う2つに分けます。
//
// 【根拠】
//   労働基準法37条1項ただし書き。1か月の時間外労働が60時間を超えた分は、
//   割増率が5割以上になります（60時間までは2割5分以上）。
//   中小企業への猶予は2023年3月31日で終わり、いまはすべての企業に当てはまります。
//
// 【数える期間】
//   「1か月」は暦月（1日から末日まで）です。御社は月末締めなので、
//   給与計算の対象期間とそのまま重なります。
//
// 【何を数えるか】
//   時間外労働（法定労働時間を超えた分）だけを数えます。
//   法定休日の労働は、35%の別枠なので、この60時間には入れません。
//   法定外の休日（会社が決めた休み）の労働は時間外なので入ります。
//
// 【みなし残業との関係】
//   みなし残業（固定残業代）は、60時間までの分から先に差し引きます。
//   御社のみなし残業は22時間で、60時間には届きません。
//   60時間を超えた分は、必ず5割増で払う必要があるため、
//   みなし残業で相殺しない作りにしています。
//
//   例）時間外が66時間40分（4000分）、みなし残業が22時間（1320分）のとき
//       60時間を超えた分 …  400分（5割増で払う）
//       60時間までの分   … 3600 − 1320 ＝ 2280分（2割5分増で払う）
//       合わせて2680分。みなしを引いた残業時間（4000 − 1320）と一致します。

/** 割増が変わる境目。60時間 */
export const LONG_OVERTIME_THRESHOLD_MINUTES = 60 * 60;

/** 法令で決まっている下限の割増率 */
export const LONG_OVERTIME_RATE_MINIMUM = 1.5;

export type OvertimeSplit = {
  /** 2割5分増で払う分数（みなし残業を引いたあと） */
  normalMinutes: number;
  /** 5割増で払う分数 */
  longMinutes: number;
  /** 月60時間を超えたかどうか */
  exceeded: boolean;
  /** 実際に当てられたみなし残業の分数 */
  usedDeemedMinutes: number;
};

const toMin = (v: unknown) => {
  const n = Math.round(Number(v) || 0);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/**
 * 時間外労働を、60時間までの分と超えた分に分けます。
 *
 * @param overtimeMinutes その月の時間外労働の合計（法定休日の労働は含めない）
 * @param deemedMinutes   みなし残業の分数（月給制の方だけ。それ以外は0）
 * @param thresholdMinutes 境目。既定は60時間
 */
export function splitOvertime(
  overtimeMinutes: unknown,
  deemedMinutes: unknown = 0,
  thresholdMinutes: number = LONG_OVERTIME_THRESHOLD_MINUTES,
): OvertimeSplit {
  const total = toMin(overtimeMinutes);
  const deemed = toMin(deemedMinutes);
  const threshold = toMin(thresholdMinutes) || LONG_OVERTIME_THRESHOLD_MINUTES;

  const longMinutes = Math.max(0, total - threshold);
  const upToThreshold = Math.min(total, threshold);
  const normalMinutes = Math.max(0, upToThreshold - deemed);

  return {
    normalMinutes,
    longMinutes,
    exceeded: longMinutes > 0,
    // みなし残業は60時間までの分にしか当たりません
    usedDeemedMinutes: Math.min(deemed, upToThreshold),
  };
}

/**
 * 分け方が正しいかを確かめます（テストと画面の両方で使えます）。
 *
 * みなしを引いたあとの支払い対象の合計は、
 * 「時間外の合計 − 当てたみなし残業」と必ず一致します。
 */
export function splitIsConsistent(total: unknown, split: OvertimeSplit): boolean {
  const t = toMin(total);
  return split.normalMinutes + split.longMinutes === Math.max(0, t - split.usedDeemedMinutes);
}

/** 「60時間を4時間40分超えています」のような言い方 */
export function longOvertimeLabel(split: OvertimeSplit): string {
  if (!split.exceeded) return '';
  const h = Math.floor(split.longMinutes / 60);
  const m = split.longMinutes % 60;
  const time = m === 0 ? `${h}時間` : h === 0 ? `${m}分` : `${h}時間${m}分`;
  return `月60時間を${time}超えています`;
}
