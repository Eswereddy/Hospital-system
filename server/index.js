'use strict';
const config = require('./config');
const { createDb } = require('./db');
const { createApp } = require('./app');
const events = require('./events');
const reminders = require('./services/reminders');
const { seedHospitals } = require('./services/geo');

const db = createDb(config.dbPath);
seedHospitals(db);
if (config.seedDemo && !db.prepare('SELECT 1 FROM users LIMIT 1').get()) {
  require('./seed').seed(db);
  console.log('Seeded demo data. Sign in with 9000000001 / demo1234');
}
const app = createApp(db);
const server = app.listen(config.port, () => console.log(`Jeevan Kavach on http://localhost:${config.port}  (AI providers: ${require('./ai/provider').status().configured.join(', ') || 'none, using rules fallback'})`));
setInterval(events.heartbeat, 25000).unref();
reminders.start(db);
const stop = () => server.close(() => { db.close(); process.exit(0); });
process.on('SIGINT', stop); process.on('SIGTERM', stop);
