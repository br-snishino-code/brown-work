// 勤怠の1日ごとの「区分」を言葉にします。
//
// 出すのは3つです。
//   ・休日区分 … その日が休みだったのか、出勤日だったのか
//   ・休暇区分 … 休んだ場合、何の休みだったのか
//   ・遅早区分 … 遅刻・早退があったか、その理由
//
// 【法定休日について】
//   就業規則では、法定休日を特定の曜日に決めず、
//   「4週間を通じて4日以上の休日を与えること」で代えています。
//   そのため、ある1日を見て「これは法定休日」と言い切ることはできません。
//   ここでは事実（シフトが休み／祝日／土日）だけを書き、
//   法定休日かどうかの判定はしません。

export type ShiftLike = { kind?: string | null; place?: string | null } | null | undefined;
export type LeaveLike = {
  type?: string | null;
  half?: boolean | null;
  halfKind?: string | null;
  hours?: number | null;
} | null | undefined;

/* ───────── 休日区分 ───────── */

export type HolidayKindInput = {
  /** 曜日（0=日 … 6=土） */
  weekday: number;
  /** 国民の祝日の名前。祝日でなければ null */
  holidayName?: string | null;
  /** その日のシフト */
  shift?: ShiftLike;
};

/**
 * その日が休みだったかを言葉にします。
 * 出勤日なら空文字（表を見やすくするため、何も書きません）。
 */
export function holidayKind({ weekday, holidayName, shift }: HolidayKindInput): string {
  const offByShift = shift?.kind === 'off';
  const name = String(holidayName || '').trim();
  const parts: string[] = [];

  if (name) parts.push('祝日');
  else if (weekday === 0) parts.push('日');
  else if (weekday === 6) parts.push('土');

  if (offByShift) {
    // シフトで休みと決まっている日。土日祝と重なることもあります
    return parts.length ? `公休（${parts.join('')}）` : '公休';
  }
  return parts.join('');
}

/** 休日区分に添える説明（祝日名など）。無ければ空文字 */
export function holidayKindNote({ holidayName }: { holidayName?: string | null }): string {
  return String(holidayName || '').trim();
}

/* ───────── 休暇区分 ───────── */

export type LeaveKindInput = {
  /** その日を覆う承認済みの休暇申請 */
  leave?: LeaveLike;
  /** その日のシフト */
  shift?: ShiftLike;
  /** その日に出勤の打刻があるか */
  hasClockIn: boolean;
  /** その日が、シフト上の出勤日か */
  scheduledWork: boolean;
};

/**
 * 休んだ場合、何の休みだったかを言葉にします。
 *
 * 「欠勤」は断定しません。当日欠勤のときに申請を出す運用になっていないため、
 * 申請が無い＝欠勤とは限らないからです。「欠勤？」と出して、
 * 管理者が見て判断できるようにします。
 */
export function leaveKind({ leave, shift, hasClockIn, scheduledWork }: LeaveKindInput): string {
  const type = String(leave?.type || '').trim();
  if (type) {
    const half = leave?.half === true || Boolean(String(leave?.halfKind || '').trim());
    if (half) return `${type}（半休）`;
    const hours = Number(leave?.hours);
    if (Number.isFinite(hours) && hours > 0) return `${type}（${hours}時間）`;
    return type;
  }
  // シフトが「有給」になっている日（申請とは別に、シフト表で決めている場合）
  if (shift?.kind === 'paid') return '有休（シフト）';
  // 出勤日なのに打刻も休暇も無い日
  if (scheduledWork && !hasClockIn) return '欠勤？';
  return '';
}

/* ───────── 遅早区分 ───────── */

export type LateEarlyInput = {
  /** 出勤打刻の区分（late / event / early_confirmed など） */
  clockInStatus?: string | null;
  /** 退勤打刻の区分（early_personal / overtime など） */
  clockOutStatus?: string | null;
};

// 画面の表に入る長さに切り詰めた言い方。
// 詳しい言い方（clockInStatusLabel / clockOutStatusLabel）は備考に入れます。
const IN_SHORT: Record<string, string> = {
  late: '遅刻',
  event: 'イベント',
  early_confirmed: '早出',
  early_manual: '早出',
  forgot_corrected: '打刻漏れ',
};
const OUT_SHORT: Record<string, string> = {
  early_event: '早退（イベント）',
  early_personal: '早退（自己都合）',
  early_other: '早退（その他）',
  early_leave: '早退',
  overtime: '残業',
  forgot_corrected_out: '打刻漏れ',
};

/**
 * 遅刻・早退の区分を言葉にします。
 * 「残業」と「早出」は遅刻・早退ではないので、ここには出しません
 * （残業時間の列に出ます）。
 */
export function lateEarlyKind({ clockInStatus, clockOutStatus }: LateEarlyInput): string {
  const parts: string[] = [];
  const i = IN_SHORT[String(clockInStatus || '')];
  const o = OUT_SHORT[String(clockOutStatus || '')];
  // 遅刻・早退・打刻漏れだけを拾います
  if (i && i !== '早出') parts.push(i);
  if (o && o !== '残業') parts.push(o);
  return parts.join(' / ');
}

/* ───────── まとめ ───────── */

export type DayKinds = {
  holiday: string;
  leave: string;
  lateEarly: string;
};

export function dayKinds(
  input: HolidayKindInput & LeaveKindInput & LateEarlyInput
): DayKinds {
  return {
    holiday: holidayKind(input),
    leave: leaveKind(input),
    lateEarly: lateEarlyKind(input),
  };
}
