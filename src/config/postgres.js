function readPostgresSettings(env) {
  function read(name, fallback, maximum) {
    const raw = env[name] ?? String(fallback);
    const value = Number(raw);
    if (!/^[1-9][0-9]*$/.test(raw) || value > maximum) throw new Error("Configuración de PostgreSQL inválida: " + name);
    return value;
  }

  const settings = {
    max: read("DB_POOL_MAX", 10, 100),
    connectionTimeoutMillis: read("DB_CONNECT_TIMEOUT_MS", 5000, 60000),
    statement_timeout: read("DB_STATEMENT_TIMEOUT_MS", 8000, 120000),
    query_timeout: read("DB_QUERY_TIMEOUT_MS", 10000, 150000),
  };
  if (settings.query_timeout <= settings.statement_timeout) {
    throw new Error("DB_QUERY_TIMEOUT_MS debe superar DB_STATEMENT_TIMEOUT_MS.");
  }
  return settings;
}

module.exports = { readPostgresSettings };
