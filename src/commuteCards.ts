// 交通費申請をカード形式で入力するための決まり。
//
// 【なぜ切り出したか】
//   スマートフォンで横に広い表を使うのは、拡大と横スクロールの往復になり
//   入力しづらいため、1件を1枚のカードにする形に変えました（2026年12月）。
//   そのとき必要になる計算（よく使う経路の割り出し、カレンダーの升目、
//   算出方法ごとの金額欄）を、画面と切り離して試せるようにここへ置いています。
//
//   管理者が承認するときの画面は、これまでどおりの表のままです。
//   何十人分もまとめて見るには、表のほうが一覧しやすいためです。

export type CommuteClaimLike = {
  submittedDate?: unknown;
  items?: Array<Record<string, unknown>> | null;
};

const str = (v: unknown) => String(v ?? '').trim();

/** 算出方法ごとに、どの金額欄を使うか */
export function amountFieldOf(calcMethod: unknown): 'unitPrice' | 'passFare' | 'excessAmount' | null {
  switch (str(calcMethod)) {
    case 'within_pass': return null;        // 定期の範囲内なので金額を入れません
    case 'excess': return 'excessAmount';
    case 'pass_fare': return 'passFare';
    case 'one_way': return 'unitPrice';
    case 'round_trip':
    default: return 'unitPrice';
  }
}

/** 金額欄に出す見出し */
export function amountLabelOf(calcMethod: unknown): string {
  switch (str(calcMethod)) {
    case 'within_pass': return '金額の入力は不要です';
    case 'excess': return '定期をはみ出した分';
    case 'pass_fare': return '定期代';
    case 'one_way': return '片道の運賃';
    case 'round_trip':
    default: return '片道の運賃（往復で2倍になります）';
  }
}

/** いま入力されている金額（算出方法に合う欄の値） */
export function currentAmountOf(row: Record<string, unknown>): string {
  const f = amountFieldOf(row?.calcMethod);
  return f ? str(row?.[f]) : '';
}

/** この行に金額が入っているか（運賃の呼び出しをするかどうかの判定に使います） */
export function hasAmount(row: Record<string, unknown>): boolean {
  return currentAmountOf(row) !== '';
}

export type FrequentRoute = {
  /** 「西向日→桂」の形。同じ区間をまとめる目印 */
  key: string;
  from: string;
  to: string;
  transport: string;
  calcMethod: string;
  unitPrice: string;
  passFare: string;
  excessAmount: string;
  /** これまでに申請した回数 */
  count: number;
  /** 1回あたりの金額（ボタンに出します） */
  amount: number;
};

/** 行の小計。commuteRows.ts の計算と同じ考え方です */
function subtotalOf(row: Record<string, unknown>): number {
  const num = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  switch (str(row?.calcMethod)) {
    case 'one_way': return num(row?.unitPrice);
    case 'pass_fare': return num(row?.passFare);
    case 'within_pass': return 0;
    case 'excess': return num(row?.excessAmount);
    default: return num(row?.unitPrice) * 2;
  }
}

/**
 * 過去の申請から「よく使う経路」を割り出します。
 *
 * 多く申請している順に並べ、同じ回数なら新しく使ったほうを先にします。
 * 運賃は、いちばん新しい申請のものを採ります（値上げに追従するため）。
 */
export function frequentRoutes(claims: CommuteClaimLike[] | null | undefined, max = 6): FrequentRoute[] {
  const byKey = new Map<string, FrequentRoute & { lastSeen: string }>();

  // 古い順に見て、新しいもので上書きしていきます
  [...(claims || [])]
    .sort((a, b) => str(a?.submittedDate).localeCompare(str(b?.submittedDate)))
    .forEach((c) => {
      const seen = str(c?.submittedDate);
      (c?.items || []).forEach((r) => {
        const from = str(r?.fromStation);
        const to = str(r?.toStation);
        if (!from || !to) return;
        const key = `${from}→${to}`;
        const before = byKey.get(key);
        byKey.set(key, {
          key, from, to,
          transport: str(r?.transport),
          calcMethod: str(r?.calcMethod) || 'round_trip',
          unitPrice: str(r?.unitPrice),
          passFare: str(r?.passFare),
          excessAmount: str(r?.excessAmount),
          count: (before?.count || 0) + 1,
          amount: subtotalOf(r),
          lastSeen: seen,
        });
      });
    });

  return [...byKey.values()]
    .sort((a, b) => b.count - a.count || b.lastSeen.localeCompare(a.lastSeen) || a.key.localeCompare(b.key))
    .slice(0, Math.max(0, max))
    .map(({ lastSeen, ...r }) => r);
}

/** よく使う経路から、入力済みの行を1つ作ります（利用日は呼ぶ側で入れます） */
export function rowFromRoute(route: FrequentRoute): Record<string, string> {
  return {
    transport: route.transport,
    fromStation: route.from,
    toStation: route.to,
    calcMethod: route.calcMethod || 'round_trip',
    unitPrice: route.unitPrice,
    passFare: route.passFare,
    excessAmount: route.excessAmount,
  };
}

/**
 * カレンダーの升目を日曜始まりで並べるための、先頭の空白の数。
 * days は対象月の日付の並び（weekday を持つもの）です。
 */
export function leadingBlanks(days: Array<{ weekday?: string }> | null | undefined): number {
  const first = (days || [])[0];
  if (!first) return 0;
  const i = ['日', '月', '火', '水', '木', '金', '土'].indexOf(str(first.weekday));
  return i < 0 ? 0 : i;
}

/** すでに入力されている日（'YYYY-MM-DD'）の一覧 */
export function usedDateKeys(rows: Array<Record<string, unknown>> | null | undefined): Set<string> {
  const set = new Set<string>();
  (rows || []).forEach((r) => {
    const d = str(r?.date);
    if (d) set.add(d);
  });
  return set;
}

/** カードの見出しに出す日付。「12月3日（水）」の形 */
export function cardDateLabel(dateKey: unknown): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str(dateKey));
  if (!m) return '利用日を選んでください';
  const d = new Date(`${str(dateKey)}T00:00:00`);
  if (Number.isNaN(d.getTime())) return '利用日を選んでください';
  const wd = ['日', '月', '火', '水', '木', '金', '土'][d.getDay()];
  return `${Number(m[2])}月${Number(m[3])}日（${wd}）`;
}

/** カードの見出しに出す区間。片方だけでも分かるようにします */
export function cardRouteLabel(row: Record<string, unknown>): string {
  const from = str(row?.fromStation);
  const to = str(row?.toStation);
  if (from && to) return `${from} → ${to}`;
  if (from) return `${from} → （降駅が未入力）`;
  if (to) return `（乗駅が未入力）→ ${to}`;
  return '区間が未入力';
}

/**
 * 指ではらったあとの動きを決めます。
 *
 * @param moved     動かした量（左にはらうとマイナス）
 * @param limit     ここまで動かしたら消す、という量
 */
export function swipeDecision(moved: unknown, limit: number): 'remove' | 'back' {
  const d = Number(moved);
  if (!Number.isFinite(d)) return 'back';
  return Math.abs(d) >= Math.abs(limit) ? 'remove' : 'back';
}

/** 動かしすぎないよう、ほどほどで止めた量を返します（向きはそのまま） */
export function cappedOffset(moved: unknown, limit: number, slack = 26): number {
  const d = Number(moved);
  if (!Number.isFinite(d)) return 0;
  const capped = Math.min(Math.abs(d), Math.abs(limit) + slack);
  return d < 0 ? -capped : capped;
}
