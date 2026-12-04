-- 108_cron_punch_address.sql
--
-- 打刻場所の住所づけ（107番）を、定期的に動かすための設定
--
-- Edge Function punch-address を30分ごとに呼びます。
-- 住所がまだ入っていない打刻をまとめて変換して書き込みます。
-- 対象が無ければ、何もせずに終わります。
--
-- 30分ごとにしているのは、住所が急いで必要なものではないからです。
-- 打刻してから遅くとも30分ほどで、管理画面に住所が出ます。
--
-- ⚠ 実行する前に、下の【書き換える3か所】を必ず直してください。
--   そのまま流すと動きません。
--
-- ⚠ この設定には合言葉が入ります。データベースを見られる人には読めます。
--   合言葉が漏れた場合は、Edge Function のシークレットを作り直し、
--   この設定も入れ直してください。
--
-- ⚠ 先に済ませておくこと
--   ① supabase/107_punch_address.sql を実行している
--   ② Edge Function をデプロイしている
--        supabase functions deploy punch-address --no-verify-jwt
--   ③ 合言葉を設定している
--        supabase secrets set PUNCH_ADDRESS_KEY=長いランダムな文字列


-- ========================================================
-- 0. 拡張機能を使えるようにする
-- ========================================================
-- 82番・104番で入れていれば、ここは何も起きません。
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
  -- ③ Edge Function に設定した合言葉（PUNCH_ADDRESS_KEY）
  v_api_key   text := 'ここに合言葉';
  -- -------------------------------------------------------------

  v_job_name  text := 'punch-address';
  v_schedule  text := '7,37 * * * *';   -- 30分ごと（毎時7分と37分）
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
      body    := '{"mode":"fill","limit":200}'::jsonb,
      -- 待ち時間の上限。既定は5秒ですが、まとめて変換すると
      -- 国土地理院への問い合わせに1件あたり0.25秒以上かかるため足りません。
      -- 打ち切られても変換そのものは最後まで動きますが、
      -- 結果が記録に残らず、うまくいったか確かめられなくなります。
      timeout_milliseconds := 120000
    );
    $cmd$,
    v_url || '/functions/v1/punch-address',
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
where jobname = 'punch-address';

-- ② 直近の実行の結果（30分ほど待ってから見てください）
select start_time as "開始", status as "結果", return_message as "メッセージ"
from cron.job_run_details
where jobid in (select jobid from cron.job where jobname = 'punch-address')
order by start_time desc
limit 5;

-- ③ Edge Function が何を返したか（pg_net の記録。少し遅れて入ります）
--    200 … 正常。「住所を入れた打刻」の件数が入っています
--    401 … 合言葉かJWTの問題
--    502 … 国土地理院につながらなかった
--    空欄 … まだ終わっていないか、待ち時間を超えました。
--           超えた場合も変換は動いているので、下の④で件数を確かめてください
select created as "時刻", status_code as "状態", content as "返事"
from net._http_response
order by created desc
limit 5;

-- ④ 住所が入った件数と、まだ入っていない件数
select
  (select count(*) from public.attendance_records where clock_in_address is not null)
    as "住所が入った出勤打刻",
  (select count(*) from public.attendance_records
    where clock_in_location is not null and clock_in_address is null)
    as "まだ入っていない出勤打刻";
