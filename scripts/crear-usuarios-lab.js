require("dotenv").config({ quiet: true });

const { pool } = require("../src/db");
const { ADMIN, CONSULTOR, USERNAME_PATTERN } = require("../src/domain/userRoles");
const { UserRepository } = require("../src/infrastructure/postgres/userRepository");
const { hashPassword, verifyPassword } = require("../src/infrastructure/passwords");

async function main() {
  const accounts = [ADMIN, CONSULTOR].map(role => ({
    role,
    username: process.env[`LAB_${role}_USERNAME`],
    password: process.env[`LAB_${role}_PASSWORD`],
  }));
  if (accounts.some(({ username, password }) => !username || !USERNAME_PATTERN.test(username) ||
    !password || password.length < 16 || password.length > 128) ||
    accounts[0].username === accounts[1].username || accounts[0].password === accounts[1].password) {
    console.error("Configura dos usuarios distintos y contraseñas distintas de 16 a 128 caracteres en LAB_*.");
    process.exitCode = 1;
    return;
  }
  // Una misma transacción evita dejar solo una cuenta creada si falla la segunda.
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query("BEGIN");
    const transactionalUsers = new UserRepository(client);
    for (const { role, username, password } of accounts) {
      const existing = await transactionalUsers.findByUsername(username);
      if (existing && (existing.role !== role || !existing.active || !await verifyPassword(password, existing.hash))) {
        throw new Error("Cuenta incompatible");
      }
      if (!existing && !await transactionalUsers.createIfAbsent(username, await hashPassword(password), role)) {
        throw new Error("Creación concurrente");
      }
    }
    await client.query("COMMIT");
    console.log("Cuentas ADMIN y CONSULTOR disponibles. Se conservaron las cuentas existentes.");
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { discard = true; }
    throw error;
  } finally {
    client.release(discard);
  }
}

main().catch(() => {
  console.error("No se pudieron preparar las cuentas. Revisa la migración, la conexión y los nombres de usuario.");
  process.exitCode = 1;
}).finally(() => pool.end());
