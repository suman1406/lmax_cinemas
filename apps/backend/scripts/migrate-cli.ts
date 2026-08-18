import { migrate } from './migrate';

const url =
  process.env.MIGRATIONS_DATABASE_URL ??
  'postgres://postgres:postgres@localhost:5432/lmax';

migrate(url)
  .then((applied) => {
    console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Up to date.');
  })
  .catch((err: Error) => {
    console.error(err.message);
    process.exit(1);
  });
