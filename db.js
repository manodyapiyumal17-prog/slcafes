const fs = require('node:fs');
const path = require('node:path');
const { Pool: PgPool } = require('pg');

function addRequiredSslMode(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('DATABASE_URL must be a valid PostgreSQL URL. Copy the Session Pooler URI from Supabase and replace its password placeholder.');
  }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol) || !parsed.hostname) {
    throw new Error('DATABASE_URL must use the postgres:// or postgresql:// scheme and include a database host.');
  }
  const isLocal = ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname);
  if (!isLocal && !parsed.searchParams.has('sslmode')) parsed.searchParams.set('sslmode', 'require');
  return parsed.toString();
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
  const connectionString = addRequiredSslMode(rawUrl);
  const pool = new PgPool({
    connectionString,
    max: Math.max(1, Math.min(10, Number(process.env.PG_POOL_MAX || 5))),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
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

async function runMigrations() {
  await pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);

  const files = fs.readdirSync(migrationDirectory)
    .filter(file => /^\d+_[a-z0-9_-]+\.sql$/i.test(file))
    .sort();

  for (const file of files) {
    const version = Number(file.split('_', 1)[0]);
    const existing = await pool.query('SELECT version FROM schema_migrations WHERE version = $1', [version]);
    if (existing.rowCount) continue;

    const migrationSql = fs.readFileSync(path.join(migrationDirectory, file), 'utf8');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const statements = migrationSql.split(';').map(statement => statement.trim()).filter(Boolean);
      for (const statement of statements) await client.query(statement);
      await client.query('INSERT INTO schema_migrations (version, name) VALUES ($1, $2)', [version, file]);
      await client.query('COMMIT');
      console.log(`Applied PostgreSQL migration ${file}`);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw new Error(`Database migration ${file} failed: ${error.message}`);
    } finally {
      client.release();
    }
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
  shouldSeedDemoData
};
