const { Pool } = require("pg");

const pool = new Pool({
  host: process.env.DB_HOST || "localhost",
  port: Number(process.env.DB_PORT || 5433),
  database: process.env.DB_NAME || "chinook",
  user: process.env.DB_USER || "chinook_user",
  password: process.env.DB_PASSWORD,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

pool.on("error", (error) => {
  console.error("Error en una conexión inactiva de PostgreSQL:", error.message);
});

async function verificarConexion() {
  const resultado = await pool.query(
    "SELECT current_database() AS base_datos, NOW() AS fecha_servidor",
  );

  console.log("Conexión exitosa con PostgreSQL");
  console.log("Base de datos:", resultado.rows[0].base_datos);
}

module.exports = {
  pool,
  verificarConexion,
};
