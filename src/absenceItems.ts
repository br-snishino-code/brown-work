// 欠勤控除のもとになる項目の決まり。
//
// 【なぜ要るか】
//   これまで欠勤控除は基本給だけを対象にしていました（ジョブカンと同じ出し方）。
//   御社の賃金規程で手当も対象にする場合に備えて、
//   どの手当を含めるかを画面から選べるようにします。
//
//   既定は「基本給のみ」です。何も選ばなければ、これまでと同じ金額になります。
//
// 【計算】
//   欠勤控除単価 ＝（基本給 ＋ 選んだ手当の合計）÷ 所定労働日数
//   欠勤控除　　 ＝ 単価 × 欠勤日数
//
// 【気をつけること】
//   欠勤控除は「働かなかった分を払わない」ものなので、
//   何をどれだけ引くかは賃金規程の定めに従う必要があります。
//   規程に定めのない控除は、賃金の全額払い（労働基準法第24条）に反する恐れがあります。
//   この設定は規程を読み替えるものではなく、規程どおりに計算するためのものです。

/** 欠勤控除の対象にするとき、とくに確認したほうがよい手当 */
export const ABSENCE_CAUTION_ITEMS = [
  '通勤手当', '交通費', '定期代',
];

const str = (v: unknown) => String(v ?? '').trim();

/**
 * 注意を出したほうがよい手当かどうか。
 *
 * 通勤手当を1か月の定期代で払っている場合、欠勤した日があっても
 * 定期代そのものは変わりません。それを日割りで引くと、
 * 実際には減っていない費用まで差し引くことになります。
 * あくまで画面に注意を出すための目安で、最後は人が決めます。
 */
export function isAbsenceCautionItem(label: unknown): boolean {
  const name = str(label);
  if (!name) return false;
  return ABSENCE_CAUTION_ITEMS.some((x) => name.includes(x));
}

/**
 * 欠勤控除の対象にする手当の名前を読みます。
 * 保存が無いときは空＝「基本給のみ」で、これまでの動きです。
 */
export function parseAbsenceItems(raw: unknown): string[] {
  let list: unknown = null;
  if (typeof raw === 'string' && raw.trim()) {
    try { list = JSON.parse(raw); } catch { list = null; }
  } else if (Array.isArray(raw)) {
    list = raw;
  }
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  list.forEach((x) => {
    const label = str(x);
    // 基本給は必ず対象なので、一覧には持ちません
    if (!label || label === '基本給' || seen.has(label)) return;
    seen.add(label);
    out.push(label);
  });
  return out;
}

export type ItemLike = {
  label?: unknown;
  amount?: unknown;
  kind?: unknown;
  source?: unknown;
  enabled?: unknown;
};

export type AbsenceBase = {
  /** 基本給に足す手当の合計 */
  total: number;
  /** 足した内訳（画面の根拠に使います） */
  parts: Array<{ label: string; amount: number }>;
};

/**
 * その方の、欠勤控除の対象にする手当の月額の合計。
 *
 * 割増基礎単価の出し方と同じ考え方です。
 *   employeeItems … スタッフ詳細の「毎月の固定支給項目」
 *   groupItems    … 給与規定グループの固定額
 * 同じ名前が両方にあるときは、スタッフ詳細の金額を使います
 * （給与明細を作るときと同じ考え方です）。
 */
export function absenceAllowanceTotal({
  wanted,
  employeeItems = [],
  groupItems = [],
}: {
  wanted?: string[] | null;
  employeeItems?: ItemLike[] | null;
  groupItems?: ItemLike[] | null;
}): AbsenceBase {
  const list = (wanted || []).filter(Boolean);
  if (list.length === 0) return { total: 0, parts: [] };

  const byLabel = new Map<string, number>();
  (groupItems || []).forEach((x) => {
    if (x?.source === 'fixed' && x.enabled !== false) {
      byLabel.set(str(x.label), Math.max(0, Math.round(Number(x.amount) || 0)));
    }
  });
  (employeeItems || []).forEach((x) => {
    if (x?.kind !== 'payment') return;
    const label = str(x.label);
    if (!label) return;
    byLabel.set(label, Math.max(0, Math.round(Number(x.amount) || 0)));
  });

  const parts: Array<{ label: string; amount: number }> = [];
  let total = 0;
  list.forEach((label) => {
    const amount = byLabel.get(label);
    if (!(Number(amount) > 0)) return;
    parts.push({ label, amount: Number(amount) });
    total += Number(amount);
  });
  return { total, parts };
}

/** 画面に出す根拠の一文。「基本給 300,000円＋役職手当 20,000円」の形 */
export function absenceBaseLabel(baseAmount: unknown, parts: AbsenceBase['parts']): string {
  const base = Math.max(0, Math.round(Number(baseAmount) || 0));
  const yen = (n: number) => `${n.toLocaleString('ja-JP')}円`;
  if (!parts || parts.length === 0) return `基本給 ${yen(base)}`;
  return `基本給 ${yen(base)}＋${parts.map((p) => `${p.label} ${yen(p.amount)}`).join('＋')}`;
}
