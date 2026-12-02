-- 106_weekend_absence_exemptions.sql
--
-- 土日祝の欠勤を「この日は数えない」と決められるようにします。
--
-- 【なぜ要るか】
--   土日祝皆勤手当は、土日祝に休んだ日数で金額が減ります（既定では1日につき5,000円）。
--   ところが御社では、当日欠勤したあと別の日に振り替えて出勤することがあり、
--   その場合に手当が減るのは実態に合いません。
--
--   当日欠勤のときに休暇申請を出す運用になっていないため、
--   システムからは「振り替えたのか、そのまま休んだのか」が分かりません。
--   そこで、管理者が1日ずつ「この日は数えない」と決められるようにします。
--
--   「場合による（管理者がその都度判断）」という御社の方針に合わせ、
--   理由を残す形にしています。あとから見たときに、
--   なぜ手当が減らなかったのかが分かるようにするためです。
--
-- 【これまでとの違い】
--   いままでも、給与計算の画面で月の欠勤日数を手で直せました（weekendAbsentOverride）。
--   ただし「月に何日」という数字だけで、どの日を、なぜ外したのかが残りません。
--   この表を使うと、日ごとに理由つきで残ります。数字での上書きも残してあるので、
--   これまでのやり方もそのまま使えます。
--
-- 【安全性】
--   新しい表を1つ作るだけです。何度実行しても同じ結果になります。
--   既存のデータや計算には手を触れません。

create table if not exists public.weekend_absence_exemptions (
  employee_id uuid not null references public.employees(id) on delete cascade,
  -- 対象の日（土日祝のみを想定していますが、表としては日付を制限しません）
  date date not null,
  -- 理由。swap / store / company / other:<自由記入> のいずれか
  reason text not null,
  -- 決めた管理者と、決めた日時
  decided_by uuid references public.employees(id),
  decided_at timestamptz not null default now(),
  -- 1人・1日につき1行
  primary key (employee_id, date)
);

comment on table public.weekend_absence_exemptions is
  '土日祝皆勤手当で、その日を欠勤に数えないと管理者が決めた記録。振替出勤・店舗都合など';
comment on column public.weekend_absence_exemptions.reason is
  'swap（別の日に振り替えて出勤）/ store（店舗都合）/ company（会社指示）/ other:<自由記入>';

create index if not exists weekend_absence_exemptions_date_idx
  on public.weekend_absence_exemptions (date);

alter table public.weekend_absence_exemptions enable row level security;

-- 読み取り：管理者は全員分、本人は自分の分だけ
-- （本人にも見せるのは、手当が減らなかった理由を聞かれたときに説明しやすくするためです）
drop policy if exists "weekend exemption select" on public.weekend_absence_exemptions;
create policy "weekend exemption select" on public.weekend_absence_exemptions
  for select to authenticated
  using (public.is_admin() or employee_id = auth.uid());

-- 書き込み：管理者だけ。本人が自分の手当を増やせてはいけません。
--
-- 「for all」で1本にまとめても同じ結果になりますが、
-- 入れる・直す・消すを1つずつ分けて書いています。
-- どの操作を誰に許しているかが、読んだだけで分かるようにするためです。
--
-- ローカルのPostgreSQLで、次のことを確かめています。
--   ・本人が自分の記録を書き換えようとしても 0行（変わらない）
--   ・本人が自分の記録を消そうとしても 0行（消えない）
--   ・本人に見えるのは自分の分だけ
--   ・管理者は入れる・直す・消すができる
drop policy if exists "weekend exemption write" on public.weekend_absence_exemptions;

drop policy if exists "weekend exemption insert" on public.weekend_absence_exemptions;
create policy "weekend exemption insert" on public.weekend_absence_exemptions
  for insert to authenticated
  with check (public.is_admin());

drop policy if exists "weekend exemption update" on public.weekend_absence_exemptions;
create policy "weekend exemption update" on public.weekend_absence_exemptions
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "weekend exemption delete" on public.weekend_absence_exemptions;
create policy "weekend exemption delete" on public.weekend_absence_exemptions
  for delete to authenticated
  using (public.is_admin());

-- ========== 結果の確認 ==========

select
  (select count(*) from information_schema.tables
    where table_schema = 'public' and table_name = 'weekend_absence_exemptions'
  ) as "作った表（1なら成功）",
  (select count(*) from pg_policies
    where schemaname = 'public' and tablename = 'weekend_absence_exemptions'
  ) as "決まりの数（4なら成功）",
  (select count(*) from public.weekend_absence_exemptions) as "いまの件数";
