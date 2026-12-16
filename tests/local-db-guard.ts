// Tests create and delete organisations. Refuse to run against anything but a local database,
// even if a shell exports a hosted Supabase DATABASE_URL.
const url = process.env.DATABASE_URL;
if (url && !/@(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\//.test(url))
  throw new Error('Refusing to run tests: DATABASE_URL is not a local disposable database');
