const fs = require('node:fs');
const path = require('node:path');
const { Pool: PgPool } = require('pg');

const MIGRATION_LOCK_KEY = 1296127051;
const MIGRATION_LOCK_SCOPE = 1;

function normalizeDatabaseUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('DATABASE_URL must be a valid PostgreSQL URL. Copy the Supabase Session Pooler URI and replace its password placeholder.');
  }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol) || !parsed.hostname) {
    throw new Error('DATABASE_URL must use postgres:// or postgresql:// and include a database host.');
  }

  const effectiveHost = (parsed.searchParams.get('host') || parsed.hostname).trim().toLowerCase().replace(/^\[|\]$/g, '');
  const isLocal = ['localhost', '127.0.0.1', '::1'].includes(effectiveHost);
  const requestedPort = parsed.searchParams.get('port') || parsed.port;
  if (!isLocal && requestedPort === '6543') {
    throw new Error('The Supabase Transaction Pooler (port 6543) is not supported. Use the Session Pooler URI on port 5432.');
  }
  if (!isLocal) {
    // Supabase documents sslmode=require as encrypted transport without certificate
    // verification. pg-connection-string v2 changed the default interpretation of
    // "require" to stricter certificate verification. Keep the documented Supabase
    // behavior explicit, while refusing plaintext connections. verify-full preserves
    // Node's certificate/hostname checks; verify-ca requires sslrootcert and checks the
    // CA chain without validating the hostname.
    const requestedMode = (parsed.searchParams.get('sslmode') || '').toLowerCase();
    const strictMode = requestedMode === 'verify-full' || requestedMode === 'verify-ca';
    parsed.searchParams.set('sslmode', strictMode ? requestedMode : 'require');
    parsed.searchParams.set('uselibpqcompat', 'true');
  }
  return parsed.toString();
}

function getPoolMax() {
  const raw = process.env.PG_POOL_MAX;
  if (raw === undefined || raw === '') return 5;
  if (!/^\d+$/.test(raw)) throw new Error('PG_POOL_MAX must be a whole number between 1 and 10.');
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > 10) {
    throw new Error('PG_POOL_MAX must be a whole number between 1 and 10.');
  }
  return value;
}

function createPool() {
  if (process.env.NODE_ENV === 'test' && process.env.PGLITE_TEST === 'true') {
    const { PGlite } = require('@electric-sql/pglite');
    const testDb = new PGlite();
    const pool = {
      query: (sql, values = []) => testDb.query(sql, values),
      connect: async () => ({
        query: (sql, values = []) => testDb.query(sql, values),
        release: () => {}
      }),
      end: () => testDb.close()
    };
    return { pool, testDb };
  }

  const rawUrl = process.env.DATABASE_URL;
  if (!rawUrl) {
    throw new Error('DATABASE_URL is required. Set it to your Supabase PostgreSQL Session Pooler connection string (keep it private).');
  }
  const connectionString = normalizeDatabaseUrl(rawUrl);
  const pool = new PgPool({
    connectionString,
    max: getPoolMax(),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
    statement_timeout: 30000,
    application_name: 'ceyloncafe-lk'
  });
  pool.on('error', error => {
    // Do not log connection strings or secrets.
    console.error('Unexpected idle PostgreSQL client error:', error.message);
  });
  return { pool, testDb: null };
}

const { pool, testDb } = createPool();
const migrationDirectory = path.join(__dirname, 'database', 'migrations');

function splitSqlStatements(sql) {
  const statements = [];
  let current = '';
  let state = 'normal';
  let blockDepth = 0;
  let dollarDelimiter = '';

  for (let index = 0; index < sql.length; index += 1) {
    const character = sql[index];
    const next = sql[index + 1];

    if (state === 'single' || state === 'escapeSingle') {
      current += character;
      if (state === 'escapeSingle' && character === '\\' && next !== undefined) {
        current += next;
        index += 1;
      } else if (character === "'" && next === "'") {
        current += next;
        index += 1;
      } else if (character === "'") {
        state = 'normal';
      }
      continue;
    }
    if (state === 'double') {
      current += character;
      if (character === '"' && next === '"') {
        current += next;
        index += 1;
      } else if (character === '"') {
        state = 'normal';
      }
      continue;
    }
    if (state === 'lineComment') {
      current += character;
      if (character === '\n') state = 'normal';
      continue;
    }
    if (state === 'blockComment') {
      if (character === '/' && next === '*') {
        current += '/*';
        index += 1;
        blockDepth += 1;
      } else if (character === '*' && next === '/') {
        current += '*/';
        index += 1;
        blockDepth -= 1;
        if (blockDepth === 0) state = 'normal';
      } else {
        current += character;
      }
      continue;
    }
    if (state === 'dollar') {
      if (sql.startsWith(dollarDelimiter, index)) {
        current += dollarDelimiter;
        index += dollarDelimiter.length - 1;
        state = 'normal';
      } else {
        current += character;
      }
      continue;
    }

    if (character === '-' && next === '-') {
      current += '--';
      index += 1;
      state = 'lineComment';
    } else if (character === '/' && next === '*') {
      current += '/*';
      index += 1;
      blockDepth = 1;
      state = 'blockComment';
    } else if (character === "'") {
      const previous = sql[index - 1];
      const beforePrevious = sql[index - 2];
      const isEscapeString = (previous === 'e' || previous === 'E')
        && (beforePrevious === undefined || !/[a-z0-9_$]/i.test(beforePrevious));
      current += character;
      state = isEscapeString ? 'escapeSingle' : 'single';
    } else if (character === '"') {
      current += character;
      state = 'double';
    } else if (character === '$') {
      const delimiter = sql.slice(index).match(/^\$(?:[a-zA-Z_][a-zA-Z0-9_]*)?\$/)?.[0];
      if (delimiter) {
        current += delimiter;
        index += delimiter.length - 1;
        dollarDelimiter = delimiter;
        state = 'dollar';
      } else {
        current += character;
      }
    } else if (character === ';') {
      if (current.trim()) statements.push(current.trim());
      current = '';
    } else {
      current += character;
    }
  }

  if (current.trim()) statements.push(current.trim());
  return statements;
}

async function runMigrations() {
  const client = await pool.connect();
  let lockAcquired = false;
  try {
    // A schema rewrite or another instance's migration can legitimately take longer
    // than the application's normal 30-second statement timeout.
    await client.query('SET statement_timeout = 0');
    // Serialize boot-time migrations across all Render instances sharing this database.
    await client.query('SELECT pg_advisory_lock($1, $2)', [MIGRATION_LOCK_KEY, MIGRATION_LOCK_SCOPE]);
    lockAcquired = true;

    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);

    const migrations = fs.readdirSync(migrationDirectory)
      .filter(file => /^\d+_[a-z0-9_-]+\.sql$/i.test(file))
      .map(file => ({ file, version: Number(file.split('_', 1)[0]) }))
      .sort((left, right) => left.version - right.version || left.file.localeCompare(right.file));

    for (let index = 0; index < migrations.length; index += 1) {
      const { file, version } = migrations[index];
      if (!Number.isSafeInteger(version) || version < 1 || version > 2147483647) {
        throw new Error(`Invalid migration version in filename ${file}.`);
      }
      if (index > 0 && migrations[index - 1].version === version) {
        throw new Error(`Duplicate PostgreSQL migration version ${version}.`);
      }

      const existing = await client.query('SELECT version FROM schema_migrations WHERE version = $1', [version]);
      if (existing.rowCount) continue;

      const migrationSql = fs.readFileSync(path.join(migrationDirectory, file), 'utf8');
      try {
        await client.query('BEGIN');
        await client.query('SET LOCAL statement_timeout = 0');
        const statements = splitSqlStatements(migrationSql);
        for (const statement of statements) await client.query(statement);
        await client.query('INSERT INTO schema_migrations (version, name) VALUES ($1, $2)', [version, file]);
        await client.query('COMMIT');
        console.log(`Applied PostgreSQL migration ${file}`);
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw new Error(`Database migration ${file} failed: ${error.message}`);
      }
    }
  } finally {
    if (lockAcquired) {
      await client.query('SELECT pg_advisory_unlock($1, $2)', [MIGRATION_LOCK_KEY, MIGRATION_LOCK_SCOPE]).catch(() => {});
    }
    await client.query('RESET statement_timeout').catch(() => {});
    client.release();
  }
}

function shouldSeedDemoData() {
  if (process.env.SEED_DEMO_DATA === 'true') return true;
  if (process.env.SEED_DEMO_DATA === 'false') return false;
  return process.env.NODE_ENV !== 'production';
}

const DEMO_CAFES = [
  {
    id: 'kandy-lakeview-brew', name: 'Kandy Lakeview Brew', city: 'Kandy',
    address: 'Sangaraja Mawatha, Kandy (sample listing)', phone: '',
    description: 'A sample cafe profile overlooking Kandy Lake, serving locally roasted coffee, Ceylon tea and fresh bakes.',
    cover: 'https://images.unsplash.com/photo-1554118811-1e0d58224f24?auto=format&fit=crop&w=1200&q=85',
    hours: '7:30 AM – 9:30 PM', fee: 10,
    menu: [
      ['Knuckles Single-Origin Cappuccino', 'Coffee & Espresso', 'Velvety microfoam over a fresh Knuckles estate espresso.', 850, 'https://images.unsplash.com/photo-1509042239860-f550ce710b93?auto=format&fit=crop&w=800&q=80'],
      ['Iced Kithul Treacle Latte', 'Coffee & Espresso', 'Chilled espresso sweetened with Sri Lankan kithul treacle.', 980, 'https://images.unsplash.com/photo-1461023058943-07fcbe16d735?auto=format&fit=crop&w=800&q=80'],
      ['Seeni Sambol Croissant', 'Bakes & Snacks', 'Buttery croissant filled with caramelised seeni sambol and cheese.', 790, 'https://images.unsplash.com/photo-1555507036-ab1f4038808a?auto=format&fit=crop&w=800&q=80'],
      ['Cardamom Wattalappam Tart', 'Desserts', 'A rich spiced custard tart finished with toasted cashews.', 1150, 'https://images.unsplash.com/photo-1563729784474-d77dbb933a9e?auto=format&fit=crop&w=800&q=80']
    ],
    tables: [['T-01', 'Lake Veranda', 'A relaxed view of the lake.'], ['T-04', 'Espresso Bar', 'Scan and order from your seat.'], ['T-06', 'Garden', 'Shaded outdoor seating.']],
    reviews: [['Sample guest', 5, 'Scenic view', 'Lovely coffee and a peaceful lake view.'], ['Sample guest 2', 5, 'Great coffee', 'The iced kithul latte was excellent.']]
  },
  {
    id: 'cinnamon-and-bean', name: 'Cinnamon & Bean', city: 'Colombo',
    address: 'Horton Place, Colombo 07 (sample listing)', phone: '',
    description: 'A sample Colombo coffee bar with Ceylon cinnamon lattes, cold brew and a comfortable all-day lounge.',
    cover: 'https://images.unsplash.com/photo-1501339847302-ac426a4a7cbb?auto=format&fit=crop&w=1200&q=85',
    hours: '7:00 AM – 11:00 PM', fee: 10,
    menu: [
      ['Ceylon Cinnamon Flat White', 'Coffee & Espresso', 'Double ristretto, silky milk and aromatic Ceylon cinnamon.', 950, 'https://images.unsplash.com/photo-1509042239860-f550ce710b93?auto=format&fit=crop&w=800&q=80'],
      ['Colombo Cold Brew Tonic', 'Coffee & Espresso', 'Slow-steeped cold brew with botanical tonic and lime.', 1050, 'https://images.unsplash.com/photo-1461023058943-07fcbe16d735?auto=format&fit=crop&w=800&q=80'],
      ['Cinnamon French Toast', 'Brunch', 'Brioche toast with cinnamon sugar and seasonal fruit.', 1450, 'https://images.unsplash.com/photo-1484723091739-30a097e8f929?auto=format&fit=crop&w=800&q=80']
    ],
    tables: [['T-01', 'Window booth', 'Power socket available.'], ['T-02', 'Espresso counter', 'Quick bar seating.']],
    reviews: [['Sample guest', 5, 'Work friendly', 'Comfortable place to work with a very good flat white.']]
  },
  {
    id: 'fort-espresso-lounge', name: 'Fort Espresso Lounge', city: 'Galle',
    address: 'Pedlar Street, Galle Fort (sample listing)', phone: '',
    description: 'A sample courtyard cafe in Galle Fort with espresso classics, king coconut refreshers and coastal brunch.',
    cover: 'https://images.unsplash.com/photo-1559925393-8be0ec4767c8?auto=format&fit=crop&w=1200&q=85',
    hours: '8:00 AM – 10:00 PM', fee: 8,
    menu: [
      ['King Coconut Cooler', 'Drinks', 'Chilled thambili water shaken with southern passionfruit.', 850, 'https://images.unsplash.com/photo-1544787219-7f47ccb76574?auto=format&fit=crop&w=800&q=80'],
      ['Galle Fort Iced Mocha', 'Coffee & Espresso', 'Double espresso, cocoa and chilled milk over ice.', 1050, 'https://images.unsplash.com/photo-1461023058943-07fcbe16d735?auto=format&fit=crop&w=800&q=80'],
      ['Coconut Pancakes', 'Brunch', 'Fluffy pancakes with coconut, treacle and tropical fruit.', 1350, 'https://images.unsplash.com/photo-1528207776546-365bb710ee93?auto=format&fit=crop&w=800&q=80']
    ],
    tables: [['T-01', 'Courtyard arch', 'A breezy courtyard table.']],
    reviews: [['Sample guest', 5, 'Courtyard', 'A lovely place to stop after exploring the Fort.']]
  },
  {
    id: 'negombo-bean-house', name: 'Negombo Bean House', city: 'Negombo',
    address: 'Porutota Road, Negombo (sample listing)', phone: '',
    description: 'A sample coastal coffee stop for locally roasted brews, seafood-friendly bites and a relaxed Negombo afternoon.',
    cover: 'https://images.unsplash.com/photo-1495474472287-4d71bcdd2085?auto=format&fit=crop&w=1200&q=85',
    hours: '7:00 AM – 9:00 PM', fee: 0,
    menu: [
      ['Negombo Iced Latte', 'Coffee & Espresso', 'A smooth double shot with chilled milk.', 900, 'https://images.unsplash.com/photo-1461023058943-07fcbe16d735?auto=format&fit=crop&w=800&q=80'],
      ['Pol Roti & Lunu Miris', 'Bakes & Snacks', 'Fresh coconut roti with a house-made chilli sambol.', 650, 'https://images.unsplash.com/photo-1555507036-ab1f4038808a?auto=format&fit=crop&w=800&q=80'],
      ['Ceylon Tea Pot', 'Drinks', 'A pot of strong, bright Ceylon black tea.', 500, 'https://images.unsplash.com/photo-1544787219-7f47ccb76574?auto=format&fit=crop&w=800&q=80']
    ],
    tables: [['T-01', 'Front room', 'Order from your table.'], ['T-02', 'Garden deck', 'Outdoor seating.']],
    reviews: [['Sample guest', 5, 'Local favourite', 'Great tea and a friendly, relaxed atmosphere.']]
  }
];

async function seedDemoData() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const cafe of DEMO_CAFES) {
      await client.query(`INSERT INTO cafes
        (id, owner_id, name, city, address, phone, description, cover_url, hours, service_charge_pct, is_open, status, is_demo, reviewed_at)
        VALUES ($1, NULL, $2, $3, $4, $5, $6, $7, $8, $9, TRUE, 'approved', TRUE, NOW())
        ON CONFLICT (id) DO NOTHING`,
      [cafe.id, cafe.name, cafe.city, cafe.address, cafe.phone, cafe.description, cafe.cover, cafe.hours, cafe.fee]);

      for (const [index, item] of cafe.menu.entries()) {
        await client.query(`INSERT INTO menu_items (id, cafe_id, name, category, description, price, photo_url, in_stock, sort_order)
          VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, $8) ON CONFLICT (id) DO NOTHING`,
        [`${cafe.id}-demo-item-${index + 1}`, cafe.id, item[0], item[1], item[2], item[3], item[4], index]);
      }
      for (const [index, table] of cafe.tables.entries()) {
        await client.query(`INSERT INTO cafe_tables (id, cafe_id, code, zone, note)
          VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO NOTHING`,
        [`${cafe.id}-demo-table-${index + 1}`, cafe.id, table[0], table[1], table[2]]);
      }
      for (const [index, review] of cafe.reviews.entries()) {
        await client.query(`INSERT INTO reviews (id, cafe_id, author, rating, highlight, comment)
          VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (id) DO NOTHING`,
        [`${cafe.id}-demo-review-${index + 1}`, cafe.id, review[0], review[1], review[2], review[3]]);
      }
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function transaction(callback) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

const databaseReady = (async () => {
  if (testDb) {
    // Mirror the Supabase Data API roles so migration hardening is tested locally.
    await pool.query('CREATE ROLE anon NOLOGIN');
    await pool.query('CREATE ROLE authenticated NOLOGIN');
    await pool.query('CREATE ROLE service_role NOLOGIN');
    // Simulate older Supabase projects that auto-grant public schema objects to Data API roles.
    await pool.query('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role');
    await pool.query('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role');
  }
  await runMigrations();
  if (shouldSeedDemoData()) await seedDemoData();
})();

module.exports = {
  pool,
  testDb,
  databaseReady,
  runMigrations,
  seedDemoData,
  transaction,
  shouldSeedDemoData,
  normalizeDatabaseUrl
};
