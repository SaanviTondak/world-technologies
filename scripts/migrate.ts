import { readFile, readdir } from 'node:fs/promises';
import { sql } from '../lib/db';
await sql`create table if not exists workspace_migrations(name text primary key,applied_at timestamptz not null default now())`;
for (const name of (await readdir('supabase/migrations'))
  .filter((x) => x.endsWith('.sql'))
  .sort()) {
  if ((await sql`select 1 from workspace_migrations where name=${name}`).length) continue;
  await sql.begin(async (tx) => {
    await tx.unsafe(await readFile(`supabase/migrations/${name}`, 'utf8'));
    await tx`insert into workspace_migrations(name) values (${name})`;
  });
  console.log('Applied', name);
}
await sql.end();
