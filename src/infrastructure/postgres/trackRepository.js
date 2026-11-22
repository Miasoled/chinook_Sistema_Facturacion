class TrackRepository {
  constructor(database) { this.database = database; }

  async findByIds(ids, executor) {
    const result = await executor.query(
      `SELECT "TrackId", "Name", "UnitPrice" FROM "Track"
       WHERE "TrackId" = ANY($1::integer[])`, [ids]);
    return result.rows;
  }

  async search({ query, limit, offset }) {
    const count = await this.database.query(
      `SELECT COUNT(*)::int AS total FROM "Track"
       WHERE "Name" ILIKE '%' || $1 || '%'`, [query]);
    const tracks = await this.database.query(
      `SELECT "TrackId", "Name", "Composer", "Milliseconds", "UnitPrice"
       FROM "Track" WHERE "Name" ILIKE '%' || $1 || '%'
       ORDER BY "TrackId" LIMIT $2 OFFSET $3`, [query, limit, offset]);
    return { total: count.rows[0].total, tracks: tracks.rows };
  }
}

module.exports = { TrackRepository };
