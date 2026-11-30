-- 104_cron_attendance_alert.sql
--
-- 毎朝の打刻漏れのお知らせ（103番）を動かすための定時実行の設定
--
-- Edge Function attendance-alert を15分ごとに呼びます。
-- 実際に送るかどうかは Edge Function の中で判断します
-- （設定した時刻より前なら何もせず、1日1回だけ送ります）。
--
-- 15分ごとにしているのは、予約公開（82番）と同じ考え方です。
-- 「10:00に送る」と設定すると、10:00〜10:15のあいだに届きます。
--
-- ⚠ 実行する前に、下の【書き換える3か所】を必ず直してください。
--   そのまま流すと動きません。
--
-- ⚠ この設定には合言葉が入ります。データベースを見られる人には読めます。
--   合言葉が漏れた場合は、Edge Function のシークレットを作り直し、
--   この設定も入れ直してください。
--
-- ⚠ 先に済ませておくこと
--   ① supabase/103_attendance_alert.sql を実行している
--   ② Edge Function をデプロイしている
--        supabase functions deploy attendance-alert --no-verify-jwt
--   ③ 合言葉を設定している
--        supabase secrets set ATTENDANCE_ALERT_KEY=長いランダムな文字列


-- ========================================================
-- 0. 拡張機能を使えるようにする
-- ========================================================
-- 82番で入れていれば、ここは何も起きません。
create extension if not exists pg_cron;
create extension if not exists pg_net;


-- ========================================================
-- 1. 定時実行の登録
-- ========================================================
do $do$
declare
  -- 【書き換える3か所】-----------------------------------------
  -- ① プロジェクトのURL（末尾のスラッシュは付けない）
  v_url       text := 'https://ここにプロジェクト名.supabase.co';
  -- ② anon キー（公開鍵のほう。service_role は使わないこと）
  v_anon_key  text := 'ここにanonキー';
  -- ③ Edge Function に設定した合言葉（ATTENDANCE_ALERT_KEY）
  v_api_key   text := 'ここに合言葉';
  -- -------------------------------------------------------------

  v_job_name  text := 'attendance-alert';
  v_schedule  text := '*/15 * * * *';   -- 15分ごと
  v_command   text;
begin
  if v_url like '%ここに%' or v_anon_key like '%ここに%' or v_api_key like '%ここに%' then
    raise exception '書き換える3か所がそのままです。URL・anonキー・合言葉を入れてから実行してください。';
  end if;

  -- すでに同じ名前で登録されていれば、いったん外す（二重に呼ばれないように）
  perform cron.unschedule(v_job_name)
  where exists (select 1 from cron.job where jobname = v_job_name);

  v_command := format(
    $cmd$
    select net.http_post(
      url     := %L,
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', %L,
        'x-api-key',     %L
      ),
      body    := '{}'::jsonb
    );
    $cmd$,
    v_url || '/functions/v1/attendance-alert',
    'Bearer ' || v_anon_key,
    v_api_key
  );

  perform cron.schedule(v_job_name, v_schedule, v_command);
  raise notice '登録しました：% （%）', v_job_name, v_schedule;
end
$do$;


-- ========================================================
-- 2. 確認
-- ========================================================
-- ① 登録できているか（1行出れば成功）
select jobname as "名前", schedule as "実行間隔", active as "動いているか"
from cron.job
where jobname = 'attendance-alert';

-- ② 直近の実行の結果（15分ほど待ってから見てください）
select start_time as "開始", status as "結果", return_message as "メッセージ"
from cron.job_run_details
where jobid in (select jobid from cron.job where jobname = 'attendance-alert')
order by start_time desc
limit 5;

-- ③ Edge Function が何を返したか（pg_net の記録。少し遅れて入ります）
--    200 … 正常。中身に「送る時刻（10:00）より前です」などが入ります
--    401 … 合言葉かJWTの問題
--    500 … シークレットが未設定
select created as "時刻", status_code as "状態", content as "返事"
from net._http_response
order by created desc
limit 5;

-- ④ 送った記録（毎朝1行ずつ増えます）
select date as "日付", target_count as "知らせた人数", mail_count as "送ったメール数", sent_at as "送った時刻"
from public.attendance_alert_runs
order by date desc
limit 7;


-- ========================================================
-- 3. やめたいとき
-- ========================================================
-- 設定画面で「使わない」にするだけでも止まります（呼び出しは続きますが、
-- 何もせずに終わります）。呼び出しそのものを止めたいときは下を実行します。
-- select cron.unschedule('attendance-alert');
