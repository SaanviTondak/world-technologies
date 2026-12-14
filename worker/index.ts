import { tick, reconcileKnownCalls } from './processor';
import { sql } from '../lib/db';
let stopping = false;
for (const signal of ['SIGTERM', 'SIGINT'])
  process.on(signal, () => {
    stopping = true;
  });
console.log('World Technologies worker started. No realtime audio passes through this process.');
let ticks = 0;
while (!stopping) {
  try {
    await tick();
    if (++ticks % 60 === 0) await reconcileKnownCalls();
  } catch {
    console.error(
      'Worker database/configuration error. Check database connectivity; no automatic paid retry.',
    );
  }
  await new Promise((r) => setTimeout(r, 1000));
}
await sql.end();
