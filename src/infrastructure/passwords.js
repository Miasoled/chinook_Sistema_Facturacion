const { randomBytes, scrypt, timingSafeEqual } = require("node:crypto");
const { promisify } = require("node:util");

const derive = promisify(scrypt);
const options = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const prefix = "scrypt$32768$8$1";
const dummy = Buffer.alloc(64);
const dummySalt = randomBytes(16);

async function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = await derive(password, salt, 64, options);
  return [prefix, salt.toString("hex"), hash.toString("hex")].join("$");
}

async function verifyPassword(password, stored) {
  const match = /^scrypt\$32768\$8\$1\$([0-9a-f]{32})\$([0-9a-f]{128})$/.exec(stored ?? "");
  const salt = match ? Buffer.from(match[1], "hex") : dummySalt;
  const expected = match ? Buffer.from(match[2], "hex") : dummy;
  const actual = await derive(password, salt, expected.length, options);
  return timingSafeEqual(actual, expected) && Boolean(match);
}

module.exports = { hashPassword, verifyPassword };
