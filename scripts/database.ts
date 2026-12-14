import EmbeddedPostgres from 'embedded-postgres';
import { existsSync } from 'node:fs';
const pg = new EmbeddedPostgres({
  databaseDir: '.data/postgres',
  user: 'postgres',
  password: 'local-demo-only',
  port: 55432,
  persistent: true,
  initdbFlags: ['--locale=C', '--encoding=UTF8'],
  postgresFlags: ['-h', '127.0.0.1'],
  onLog: () => {},
  onError: console.error,
});
if (!existsSync('.data/postgres/PG_VERSION')) await pg.initialise();
await pg.start();
console.log('Demo PostgreSQL listening on 127.0.0.1:55432. Keep this terminal open.');
for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.on(signal, async () => {
    await pg.stop();
    process.exit(0);
  });
setInterval(() => {}, 60_000);
