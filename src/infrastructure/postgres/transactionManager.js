const { randomUUID } = require("node:crypto");
const { performance } = require("node:perf_hooks");
const { log, errorFields } = require("../logger");
const {
  observePostgresError,
  postgresFailure,
  damagedConnection,
  postgresLogFields,
} = require("./postgresErrorMapper");

class PostgresTransactionManager {
  constructor(pool) {
    this.pool = pool;
  }

  async run(work) {
    const transactionId = randomUUID();
    const start = performance.now();
    const record = (level, event, fields) =>
      log(level, event, {
        transactionId,
        durationMs: Math.round(performance.now() - start),
        ...fields,
      });
    let client;
    let stage = "acquire";
    let active = false;
    let discardClient = false;
    let clientFailure;
    const onClientError = (error) => {
      clientFailure ??= observePostgresError(error, stage);
    };
    const executor = {
      async query(...args) {
        if (clientFailure) throw clientFailure;
        try {
          return await client.query(...args);
        } catch (error) {
          throw observePostgresError(error, stage);
        }
      },
    };
    try {
      client = await this.pool.connect();
      client.on?.("error", onClientError);
      stage = "begin";
      await executor.query("BEGIN");
      active = true;
      record("debug", "database.transaction.begin", { stage });
      stage = "work";
      const result = await work(executor);
      if (clientFailure) throw clientFailure;
      stage = "commit";
      const confirmation = await executor.query("COMMIT");
      active = false;
      if (confirmation?.command === "ROLLBACK") {
        record("warn", "database.transaction.rollback", {
          stage,
          outcome: "rolled_back",
        });
        throw new Error("PostgreSQL revirtió la transacción al confirmar.");
      }
      record("info", "database.transaction.commit", {
        stage,
        outcome: "committed",
      });
      return result;
    } catch (error) {
      if (stage === "acquire") observePostgresError(error, stage);
      const fields = {
        ...errorFields(error),
        ...postgresLogFields(error),
        stage,
      };
      if (postgresFailure(error)?.code === "TRANSACTION_OUTCOME_UNKNOWN") {
        discardClient = true;
        record("error", "database.transaction.uncertain", {
          ...fields,
          outcome: "unknown",
        });
      } else if (clientFailure || damagedConnection(error)) {
        discardClient = true;
        record("error", "database.transaction.failure", {
          ...fields,
          outcome: "failed",
        });
      } else if (active) {
        try {
          await client.query("ROLLBACK");
          record("warn", "database.transaction.rollback", {
            ...fields,
            outcome: "rolled_back",
          });
        } catch (rollbackError) {
          observePostgresError(rollbackError, "rollback");
          discardClient = true;
          record("error", "database.transaction.rollback_failure", {
            ...errorFields(rollbackError),
            ...postgresLogFields(rollbackError),
            stage: "rollback",
            outcome: "failed",
          });
          record("error", "database.transaction.failure", {
            ...fields,
            outcome: "failed",
          });
        }
      } else {
        discardClient = stage === "begin";
        record("error", "database.transaction.failure", {
          ...fields,
          outcome: "failed",
        });
      }
      throw error;
    } finally {
      if (client) {
        try {
          client.removeListener?.("error", onClientError);
          client.release(discardClient);
          if (discardClient)
            record("warn", "database.connection.discard", {
              outcome: "discarded",
            });
        } catch (releaseError) {
          record(
            "error",
            "database.connection.release_failure",
            errorFields(releaseError),
          );
        }
      }
    }
  }
}

module.exports = { PostgresTransactionManager };
