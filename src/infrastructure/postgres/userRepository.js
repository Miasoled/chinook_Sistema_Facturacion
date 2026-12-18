class UserRepository {
  constructor(database) {
    this.database = database;
  }

  async findByUsername(username) {
    const result = await this.database.query(
      'SELECT "UserId" AS id, "Username" AS username, "PasswordHash" AS hash, "Role" AS role, "Active" AS active FROM public."AppUser" WHERE "Username" = $1',
      [username]);
    return result.rows[0] ?? null;
  }

  async findById(id) {
    const result = await this.database.query(
      'SELECT "UserId" AS id, "Username" AS username, "Role" AS role, "Active" AS active FROM public."AppUser" WHERE "UserId" = $1',
      [id]);
    return result.rows[0] ?? null;
  }

  async createIfAbsent(username, hash, role) {
    const result = await this.database.query(
      'INSERT INTO public."AppUser" ("Username", "PasswordHash", "Role") VALUES ($1, $2, $3) ON CONFLICT ("Username") DO NOTHING',
      [username, hash, role]);
    return result.rowCount === 1;
  }

  async findByExternalIdentity(provider, subject) {
    const result = await this.database.query(
      `SELECT u."UserId" AS id, u."Username" AS username, u."Role" AS role, u."Active" AS active,
        i."Provider" AS provider, i."Subject" AS subject, i."Name" AS name, i."Email" AS email, i."Picture" AS picture
       FROM public."OAuthIdentity" i JOIN public."AppUser" u ON u."UserId" = i."UserId"
       WHERE i."Provider" = $1 AND i."Subject" = $2`,
      [provider, subject]);
    return result.rows[0] ?? null;
  }

  async findExternalForUser(userId) {
    const result = await this.database.query(
      `SELECT "Provider" AS provider, "Subject" AS subject, "Name" AS name, "Email" AS email, "Picture" AS picture
       FROM public."OAuthIdentity" WHERE "UserId" = $1 ORDER BY "CreatedAt" LIMIT 1`, [userId]);
    return result.rows[0] ?? null;
  }

  async createExternalIdentity({ provider, subject, name, email, picture, passwordHash }) {
    const client = await this.database.connect();
    try {
      await client.query("BEGIN");
      let userResult;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const suffix = require("node:crypto").randomBytes(12).toString("hex");
        userResult = await client.query(
          `INSERT INTO public."AppUser" ("Username", "PasswordHash", "Role") VALUES ($1, $2, 'CONSULTOR')
           ON CONFLICT ("Username") DO NOTHING RETURNING "UserId" AS id, "Username" AS username, "Role" AS role, "Active" AS active`,
          [`oauth-${suffix}`, passwordHash]);
        if (userResult.rowCount === 1) break;
      }
      if (userResult.rowCount !== 1) throw new Error("Unable to allocate an external account identifier.");
      const inserted = await client.query(
        `INSERT INTO public."OAuthIdentity" ("Provider", "Subject", "UserId", "Name", "Email", "Picture")
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT ("Provider", "Subject") DO NOTHING`,
        [provider, subject, userResult.rows[0].id, name || null, email || null, picture || null]);
      await client.query(inserted.rowCount === 1 ? "COMMIT" : "ROLLBACK");
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { /* Preserve the original database error. */ }
      throw error;
    } finally {
      client.release();
    }
    return this.findByExternalIdentity(provider, subject);
  }

  async revokeToken(tokenId, expiresAt) {
    await this.database.query(
      `INSERT INTO public."RevokedAccessToken" ("TokenId", "ExpiresAt") VALUES ($1, to_timestamp($2))
       ON CONFLICT ("TokenId") DO NOTHING`, [tokenId, expiresAt]);
    await this.database.query(`DELETE FROM public."RevokedAccessToken" WHERE "ExpiresAt" < now()`);
  }

  async isTokenRevoked(tokenId) {
    if (!tokenId) return false;
    const result = await this.database.query(
      `SELECT 1 FROM public."RevokedAccessToken" WHERE "TokenId" = $1 AND "ExpiresAt" > now()`, [tokenId]);
    return result.rowCount > 0;
  }
}

module.exports = { UserRepository };
