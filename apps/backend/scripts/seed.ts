import { withLocalDb } from './local-db.ts';
import { seedLocalDb } from './seed-local-db.ts';

await withLocalDb('Seeded', seedLocalDb);
