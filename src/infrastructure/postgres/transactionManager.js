class PostgresTransactionManager {
  constructor(pool) {
    this.pool = pool;
  }

  async run(work) {
    const client = await this.pool.connect();
    let active = false;
    try {
      await client.query("BEGIN");
      active = true;
      const result = await work(client);
      await client.query("COMMIT");
      active = false;
      console.log("[COMMIT] Transacción confirmada");
      return result;
    } catch (error) {
      if (active) {
        try {
          await client.query("ROLLBACK");
          console.error("[ROLLBACK]", error.message);
        } catch (rollbackError) {
          console.error("Error al revertir la transacción:", rollbackError.message);
        }
      }
      throw error;
    } finally {
      client.release();
    }
  }
}

module.exports = { PostgresTransactionManager };
