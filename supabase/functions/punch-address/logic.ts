// 打刻した場所の緯度・経度を、住所の文字に直すときの決まりごと。
//
// 【使っているもの】
//   国土地理院の逆ジオコーディング（緯度・経度 → 住所）
//     https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress?lat=..&lon=..
//     返ってくるのは { "results": { "muniCd": "26206", "lv01Nm": "三宅町" } } の形です。
//     muniCd は市区町村の番号なので、名前に直す表が別に要ります。
//   市区町村の表
//     https://maps.gsi.go.jp/js/muni.js
//     中身は GSI.MUNI_ARRAY["26206"] = "26,京都府,26206,亀岡市"; のような行の集まりです。
//
// 【出典の記載について】
//   国土地理院のコンテンツは公共データ利用規約（PDL1.0）で、商用利用はできますが
//   出典の記載が必要です。画面に「出典：国土地理院」と出しています。
//
// 【出る住所の細かさ】
//   町名までです（例：京都府亀岡市三宅町）。番地は出ません。
//   またGPSには10〜50mほどの誤差があるため、隣の町名になることがあります。
//
// 【ここに何を置いているか】
//   通信そのものはしません。「返ってきた文字をどう読むか」「どう組み立てるか」だけを
//   置いています。通信を伴わないので、そのまま試せます。

/** muni.js の中身から、番号→「都道府県,市区町村」の対応表を作ります */
export function parseMuniTable(src: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!src) return out;
  // GSI.MUNI_ARRAY["26206"] = "26,京都府,26206,亀岡市";
  // 番号が引用符で囲まれていない書き方もあるため、どちらも拾います。
  const re = /MUNI_ARRAY\[\s*['"]?(\d+)['"]?\s*\]\s*=\s*['"]([^'"]*)['"]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const code = m[1];
    const parts = m[2].split(',');
    // "26,京都府,26206,亀岡市" → 2番目が都道府県、4番目が市区町村
    const pref = (parts[1] || '').trim();
    const city = (parts[3] || '').trim();
    if (!pref && !city) continue;
    out[code] = `${pref}${city}`;
    // 先頭の0が落ちた番号（例：1100）でも引けるようにしておきます
    const noPad = String(Number(code));
    if (noPad !== code && !(noPad in out)) out[noPad] = out[code];
  }
  return out;
}

/** 逆ジオコーディングの返事を読みます。読めなければ null */
export function parseReverseGeocode(
  text: string | null | undefined
): { muniCd: string; town: string } | null {
  if (!text) return null;
  let data: any;
  try { data = JSON.parse(text); } catch { return null; }
  const r = data?.results;
  if (!r || typeof r !== 'object') return null;
  // 海の上などでは results が空の配列で返ることがあります
  if (Array.isArray(r)) return null;
  const muniCd = String(r.muniCd ?? '').trim();
  // 綴りが lv01Nm のものと lv01Nam のものの両方が世に出ているため、両方見ます
  const town = String(r.lv01Nm ?? r.lv01Nam ?? '').trim();
  if (!muniCd && !town) return null;
  return { muniCd, town };
}

/** 市区町村名と町名をつないで、画面に出す住所にします */
export function buildAddress(
  muni: Record<string, string>,
  parsed: { muniCd: string; town: string } | null
): string | null {
  if (!parsed) return null;
  // 国土地理院の表は政令指定都市と行政区を全角スペースで区切っています
  // （「京都市　中京区」）。住所の書き方に合わせて詰めます。
  const city = (muni[parsed.muniCd] || muni[String(Number(parsed.muniCd))] || '')
    .replace(/[\s\u3000]+/g, '');
  // 町名が「－」だけで返ることがあります（町名が無い場所）。それは無いものとします
  const town = parsed.town === '－' || parsed.town === '-' ? '' : parsed.town;
  const addr = `${city}${town}`.trim();
  return addr ? addr : null;
}

/** 緯度・経度がまともな値か。打刻の位置情報と同じ決まりにしています */
export function validCoord(lat: unknown, lng: unknown): boolean {
  const a = Number(lat); const b = Number(lng);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  if (a < -90 || a > 90) return false;
  if (b < -180 || b > 180) return false;
  if (a === 0 && b === 0) return false;
  return true;
}

/** 問い合わせ先のURL。小数第6位までに丸めて、無駄に細かい値を送りません */
export function geocodeUrl(lat: number, lng: number): string {
  const r = (n: number) => Number(n.toFixed(6));
  return 'https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress'
    + `?lat=${r(lat)}&lon=${r(lng)}`;
}

export type PunchRow = {
  id: string;
  clock_in_location?: unknown;
  clock_out_location?: unknown;
  clock_in_address?: unknown;
  clock_out_address?: unknown;
};

export type PunchJob = { id: string; which: 'in' | 'out'; lat: number; lng: number };

/**
 * 住所がまだ入っていない打刻から、変換すべきものを拾います。
 * 同じ場所を何度も問い合わせないよう、呼ぶ側でまとめられるように
 * 緯度・経度をそのまま返します。
 */
export function jobsFromRows(rows: PunchRow[] | null | undefined): PunchJob[] {
  const out: PunchJob[] = [];
  (rows || []).forEach((row) => {
    if (!row || !row.id) return;
    ([['in', row.clock_in_location, row.clock_in_address],
      ['out', row.clock_out_location, row.clock_out_address]] as const).forEach(
      ([which, loc, addr]) => {
        if (addr !== null && addr !== undefined && String(addr).trim() !== '') return;
        const l = loc as Record<string, unknown> | null;
        if (!l || typeof l !== 'object') return;
        if (!validCoord(l.lat, l.lng)) return;
        out.push({ id: row.id, which: which as 'in' | 'out', lat: Number(l.lat), lng: Number(l.lng) });
      }
    );
  });
  return out;
}

/**
 * 同じ場所への問い合わせをまとめます。
 * 丸めは小数第4位（およそ11m）。
 *
 * 同じ事務所でもGPSは1件ずつずれるため、まとめの効きはわずかです
 * （実測で60件→25回）。丸めを粗くすればもっと減りますが、
 * 隣の町名を取り違える恐れが出るため、正確さを優先しています。
 * まったく同じ座標（出勤と退勤が同じ場所など）は確実に1回になります。
 */
export function groupJobs(jobs: PunchJob[]): Map<string, PunchJob[]> {
  const map = new Map<string, PunchJob[]>();
  jobs.forEach((j) => {
    const key = `${j.lat.toFixed(4)},${j.lng.toFixed(4)}`;
    const list = map.get(key);
    if (list) list.push(j); else map.set(key, [j]);
  });
  return map;
}

/** 1行ぶんの更新内容。出勤と退勤の両方が決まった行は、1回でまとめて書きます */
export function updatesFromResults(
  jobs: PunchJob[],
  addressOf: (job: PunchJob) => string | null
): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>();
  jobs.forEach((j) => {
    const addr = addressOf(j);
    if (!addr) return;
    const cur = out.get(j.id) || {};
    cur[j.which === 'in' ? 'clock_in_address' : 'clock_out_address'] = addr;
    out.set(j.id, cur);
  });
  return out;
}
