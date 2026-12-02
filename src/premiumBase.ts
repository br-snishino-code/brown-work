// 割増基礎単価（残業手当・深夜手当のもとになる1時間あたりの金額）に
// 足せる手当の、選び分けです。
//
// なぜ分けるか：
//   金額を足す処理（premiumBaseAllowanceTotal）は「毎月決まった額の手当」だけを見ます。
//   「式で計算」にした手当は、給与明細を作るときに月ごとに金額が決まるため、
//   いまの作りでは基礎に入れられません。
//   それを画面で選べてしまうと、選んだのに金額が増えない（黙って0円になる）ため、
//   選べるものと選べないものを、ここで分けて画面に出し分けます。

export type PremiumItem = {
  label?: string | null;
  source?: string | null;
  enabled?: boolean;
};

export type PremiumGroups = {
  /** 画面でチェックを出すもの（毎月決まった額） */
  selectable: PremiumItem[];
  /** いまは基礎に入れられないもの（式で計算する手当） */
  notSupported: PremiumItem[];
  /** 保存に残っているが、金額が足されない名前 */
  ignored: string[];
};

const labelOf = (x: PremiumItem | null | undefined): string => String(x?.label || '').trim();

/**
 * 支給項目の一覧を、割増基礎単価に入れられるかどうかで分けます。
 *
 * @param items  payrollItemsOf(settings, 'payment') の結果
 * @param picked いま選ばれている名前（保存されているもの）
 */
export function premiumCandidateGroups(
  items: PremiumItem[] | null | undefined,
  picked: Iterable<string> | null | undefined
): PremiumGroups {
  const selectable: PremiumItem[] = [];
  const notSupported: PremiumItem[] = [];
  const seen = new Set<string>();

  (items || []).forEach((x) => {
    const label = labelOf(x);
    if (!label || label === '基本給') return;
    if (seen.has(label)) return;
    seen.add(label);
    // 自動計算（残業手当・交通費精算など）は、それ自体が割増の結果か毎月変わるもの
    if (x?.source === 'auto') return;
    if (x?.source === 'formula') {
      // 「使わない」にしている式の手当は、そもそも払っていないので出しません
      if (x?.enabled === false) return;
      notSupported.push(x);
      return;
    }
    selectable.push(x);
  });

  const ok = new Set(selectable.map(labelOf));
  const ignored: string[] = [];
  const dedupe = new Set<string>();
  Array.from(picked || []).forEach((raw) => {
    const label = String(raw || '').trim();
    if (!label || label === '基本給' || ok.has(label) || dedupe.has(label)) return;
    dedupe.add(label);
    ignored.push(label);
  });

  return { selectable, notSupported, ignored };
}

/**
 * 基礎に入れていない手当のうち、法令で外してよい7つに当てはまらないもの。
 * 選べないもの（式で計算する手当）も対象に含めます。入れる必要があるのに
 * 入っていないことは、選べるかどうかに関わらず知らせるべきだからです。
 */
export function premiumRiskyLabels(
  groups: PremiumGroups,
  picked: Iterable<string> | null | undefined,
  isExcludable: (label: string) => boolean
): string[] {
  const on = new Set(Array.from(picked || []).map((x) => String(x || '').trim()));
  const out: string[] = [];
  const seen = new Set<string>();
  [...groups.selectable, ...groups.notSupported].forEach((x) => {
    const label = labelOf(x);
    if (!label || seen.has(label)) return;
    seen.add(label);
    // 式で計算する手当は、選んでも金額が足されないため「入っている」とは数えません
    const included = on.has(label) && groups.selectable.some((y) => labelOf(y) === label);
    if (included) return;
    if (isExcludable(label)) return;
    out.push(label);
  });
  return out;
}
