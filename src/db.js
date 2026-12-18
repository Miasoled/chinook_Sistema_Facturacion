const { Pool } = require("pg");
const { log, errorFields } = require("./infrastructure/logger");
const { readPostgresSettings } = require("./config/postgres");
const { observePostgresError, postgresFailure, postgresLogFields } = require("./infrastructure/postgres/postgresErrorMapper");

class ObservedPool extends Pool {
  #unavailable = false;

  recordFailure(event, error) {
    observePostgresError(error, "query");
    if (postgresFailure(error)?.code === "DATABASE_UNAVAILABLE") this.#unavailable = true;
    log("error", event, { ...errorFields(error), ...postgresLogFields(error) });
  }

  query(...args) {
    const result = super.query(...args);
    return result?.then(value => {
      if (this.#unavailable) {
        this.#unavailable = false;
        log("info", "database.availability.recovered");
      }
      return value;
    }, error => {
      this.recordFailure("database.query.failure", error);
      throw error;
    });
  }
}

const pool = new ObservedPool({
  host: process.env.DB_HOST || "localhost",
  port: Number(process.env.DB_PORT || 5433),
  database: process.env.DB_NAME || "chinook",
  user: process.env.DB_USER || "chinook_user",
  password: process.env.DB_PASSWORD,
  idleTimeoutMillis: 30000,
  ...readPostgresSettings(process.env),
});

pool.on("error", error => {
  pool.recordFailure("database.pool.error", error);
});

async function verificarConexion() {
  await pool.query("SELECT 1");
  log("info", "database.connected");
}

module.exports = {
  pool,
  verificarConexion,
};
