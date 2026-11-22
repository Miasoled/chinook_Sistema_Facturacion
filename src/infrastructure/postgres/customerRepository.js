class CustomerRepository {
  constructor(database) { this.database = database; }

  async findById(id, executor = this.database) {
    const result = await executor.query(
      `SELECT "CustomerId", "Address", "City", "State", "Country", "PostalCode",
              "FirstName", "LastName", "Email"
       FROM "Customer" WHERE "CustomerId" = $1`, [id]);
    return result.rows[0] || null;
  }

  async list() {
    const result = await this.database.query(
      `SELECT "CustomerId", "FirstName", "LastName", "Email", "Country"
       FROM "Customer" ORDER BY "CustomerId"`);
    return result.rows;
  }
}

module.exports = { CustomerRepository };
