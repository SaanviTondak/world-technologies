-- Supabase-only optional Storage provisioning; embedded PostgreSQL does not have this schema.
do $$ begin
 if exists(select 1 from information_schema.tables where table_schema='storage' and table_name='buckets') then
  insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values('workspace-private','workspace-private',false,100000000,array['audio/mpeg','audio/wav','audio/ogg','text/plain','text/csv']) on conflict(id) do update set public=false;
 end if;
end $$;
-- No client policies: files are server-only. Authorised recording access is through /api/recordings/:id.
-- The app does not automatically copy provider audio into Storage. Recording is off by default.
