const { getDriver } = require('../db');

// Выполняется один раз для инициализации схемы. IF NOT EXISTS делает скрипт безопасным при повторном запуске.
const STATEMENTS = [
  {
    table: 'halls',
    sql: `
      CREATE TABLE IF NOT EXISTS halls (
        id Utf8 NOT NULL,
        name Utf8,
        address Utf8,
        grid_cols Int32 DEFAULT 30,
        grid_rows Int32 DEFAULT 20,
        created_at Timestamp,
        updated_at Timestamp,
        PRIMARY KEY (id)
      );`,
  },
  {
    table: 'chairs',
    sql: `
      CREATE TABLE IF NOT EXISTS chairs (
        id Utf8 NOT NULL,
        hall_id Utf8,
        number Int32,
        label Utf8,
        grid_x Int32,
        grid_y Int32,
        is_deleted Bool,
        created_at Timestamp,
        updated_at Timestamp,
        PRIMARY KEY (id),
        INDEX idx_chairs_hall_id GLOBAL ON (hall_id)
      );`,
  },
  {
    table: 'rows',
    sql: `
      CREATE TABLE IF NOT EXISTS rows (
        id Utf8 NOT NULL,
        hall_id Utf8,
        label Utf8,
        grid_x Int32,
        grid_y Int32,
        width Int32,
        height Int32,
        created_at Timestamp,
        updated_at Timestamp,
        PRIMARY KEY (id),
        INDEX idx_rows_hall_id GLOBAL ON (hall_id)
      );`,
  },
  {
    table: 'zones',
    sql: `
      CREATE TABLE IF NOT EXISTS zones (
        id Utf8 NOT NULL,
        hall_id Utf8,
        label Utf8,
        color Utf8,
        grid_x Int32,
        grid_y Int32,
        width Int32,
        height Int32,
        created_at Timestamp,
        updated_at Timestamp,
        PRIMARY KEY (id),
        INDEX idx_zones_hall_id GLOBAL ON (hall_id)
      );`,
  },
  {
    table: 'plays',
    sql: `
      CREATE TABLE IF NOT EXISTS plays (
        id Utf8 NOT NULL,
        title Utf8,
        event_type Utf8,
        genre Utf8,
        description Utf8,
        poster_url Utf8,
        start_time_utc Timestamp,
        duration_minutes Int32,
        hall_id Utf8,
        created_at Timestamp,
        updated_at Timestamp,
        PRIMARY KEY (id),
        INDEX idx_plays_start_time_utc GLOBAL ON (start_time_utc)
      );`,
  },
  {
    table: 'bookings',
    sql: `
      CREATE TABLE IF NOT EXISTS bookings (
        id Utf8 NOT NULL,
        play_id Utf8,
        chair_id Utf8,
        first_name Utf8,
        last_name Utf8,
        email Utf8,
        status Utf8,
        hold_expires_at Timestamp,
        cancel_token Utf8,
        otp_code_hash Utf8,
        otp_expires_at Timestamp,
        otp_attempts Int32 DEFAULT 0,
        otp_sent_at Timestamp,
        ticket_sent_at Timestamp,
        reminder_sent_at Timestamp,
        feedback_sent_at Timestamp,
        session_id Utf8,
        created_at Timestamp,
        updated_at Timestamp,
        PRIMARY KEY (id),
        INDEX idx_bookings_play_id GLOBAL ON (play_id),
        INDEX idx_bookings_chair_id GLOBAL ON (chair_id),
        INDEX idx_bookings_email GLOBAL ON (email),
        INDEX idx_bookings_cancel_token GLOBAL ON (cancel_token),
        INDEX idx_bookings_status_expiry GLOBAL ON (status, hold_expires_at)
      );`,
  },
];

async function main() {
  const driver = await getDriver();

  try {
    // DDL не проходит через Table-сервис (session.executeQuery): только Query Service.
    await driver.queryClient.do({
      fn: async (session) => {
        for (const { table, sql } of STATEMENTS) {
          const result = await session.execute({ text: sql });
          await result.opFinished;
          console.log(`${table}: created or already exists`);
        }
      },
    });
    console.log('schema is ready');
  } finally {
    await driver.destroy();
  }
}

main().catch((error) => {
  console.error('failed to create tables:', error);
  process.exitCode = 1;
});
