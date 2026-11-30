-- 103_attendance_alert.sql
--
-- 毎朝、出勤打刻の漏れをメールで知らせる仕組みの土台を作ります。
--
-- 【なぜ要るか】
--   確定シフトが「出勤」なのに出勤打刻がない日は、
--   これまで管理者がシステムを開いたときに画面で分かるだけでした。
--   開かなければ気づけないため、朝のうちにメールで知らせます。
--
-- 【決めたこと（2026年11月30日）】
--   ・毎朝、決まった時刻に1回だけ送る
--   ・そのとき「始業時刻から15分すぎていて、まだ打刻がない方」だけを拾う
--   ・何人いても、1通にまとめて送る
--   ・送り先は、個人情報の変更や年末調整のメール（admin_notify_email）とは
--     別に設定できるようにする
--
-- 【始業時刻をどこから取るか】
--   取り込んでいる確定シフト（shift_assignments）には時刻が入っていません。
--   入っているのは「出勤か休みか」と「勤務先」だけです。そこで、
--     ① employee_schedule_patterns の、その年月のいちばん小さい番号のパターン
--        （無ければ、それより前の年月のいちばん新しいもの）
--     ② 無ければ、給与規定グループごとの始業時刻（app_settings の group_work_hours）
--     ③ それも無ければ 09:00
--   の順で決めます。
--
--   ※ 早番・遅番のように複数のパターンを登録している方は、
--      いちばん小さい番号のパターンで判定されます。
--      その日に実際どちらで入るかは、打刻するまで分からないためです。
--      遅番の日に早めの通知が出ることがあります。
--
-- 【このSQLでやること】
--   ① 送った記録を残す表を作る（同じ日に二重で送らないため）
--   ② 設定（app_settings の attendance_alert）を、
--      一般スタッフから読めない扱いにする（メールアドレスが入るため）
--
-- 【安全性】
--   何度実行しても同じ結果になります。既存のデータには手を触れません。

-- ========== ① 送った記録を残す表 ==========

create table if not exists public.attendance_alert_runs (
  -- 対象の日（日本時間）。1日1行なので、これが主キーになります
  date date primary key,
  sent_at timestamptz not null default now(),
  -- 知らせた人数
  target_count integer not null default 0,
  -- 送り先のメールアドレスの数（0なら、送り先が未設定で送れなかった）
  mail_count integer not null default 0,
  -- 誰の分だったか（氏名と勤務先）。あとから見返せるように残します
  detail jsonb
);

comment on table public.attendance_alert_runs is
  '毎朝の出勤打刻漏れのお知らせを、その日に送ったかどうかの記録。Edge Function attendance-alert が書き込む';

alter table public.attendance_alert_runs enable row level security;

-- 管理者だけが見られます（書き込みは Edge Function が service_role で行うため、
-- ここにはポリシーを作りません）
drop policy if exists "attendance alert runs select admin" on public.attendance_alert_runs;
create policy "attendance alert runs select admin" on public.attendance_alert_runs
  for select to authenticated
  using (public.is_admin());

-- ========== ② 設定を一般スタッフから読めないようにする ==========
--
-- 101番で作った決まりに attendance_alert を足します。
-- 送り先のメールアドレスが入るため、全員から読める状態にはしません。

drop policy if exists "app settings select" on public.app_settings;
create policy "app settings select"
  on public.app_settings for select to authenticated
  using (
    key not in ('transfer_payer', 'labor_insurance', 'office_info', 'attendance_alert')
    or public.is_master_admin()
  );

-- ========== 結果の確認 ==========

select
  (select count(*) from information_schema.tables
    where table_schema = 'public' and table_name = 'attendance_alert_runs'
  ) as "作った表（1なら成功）",
  (select count(*) from pg_policies
    where schemaname = 'public' and tablename = 'app_settings' and policyname = 'app settings select'
  ) as "設定の読み取りの決まり（1なら成功）",
  coalesce(
    (select value from public.app_settings where key = 'attendance_alert'),
    '（未設定）'
  ) as "朝のお知らせの設定";
