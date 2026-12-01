'use strict';
const Database = require('better-sqlite3');
const db = new Database(':memory:');
try {
  if (db.prepare('SELECT 1 AS ok').get().ok !== 1) throw new Error('SQLite verification failed');
  console.log('SQLite binary verified for ' + process.platform + '/' + process.arch);
} finally { db.close(); }
