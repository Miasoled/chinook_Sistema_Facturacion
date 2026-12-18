const { existsSync, readdirSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const assert = require("node:assert/strict");
const { parse } = require("dotenv");

const root = join(__dirname, "..");
const files = ["README.md", "server.js", "Dockerfile", "docker-compose.yml", "docker-compose.persistence.yml",
  "package.json", "package-lock.json", ".env.example", ".dockerignore", ".gitignore", ".gitattributes"];
const directories = ["src", "public", "database", "external-service", "tests", "scripts", "docs"];

function include(directory) {
  for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
    if (entry.name.startsWith(".") || ["node_modules", "backups", "coverage", "logs"].includes(entry.name)) continue;
    const path = directory + "/" + entry.name;
    if (entry.isDirectory()) include(path);
    else if (entry.isFile() && (entry.name === "Dockerfile" || /\.(?:js|json|html|css|md|sql|sh)$/.test(entry.name))) {
      files.push(path);
    }
  }
}

directories.forEach(include);
for (const file of files) assert.ok(existsSync(join(root, file)), file);
const sample = parse(readFileSync(join(root, ".env.example")));
for (const key of ["JWT_SECRET", "LAB_ADMIN_PASSWORD", "LAB_CONSULTOR_PASSWORD"]) assert.equal(sample[key], "");
for (const required of ["database/chinook.sql", "database/initialize.sh", "external-service/package-lock.json",
  "tests/phase8-11.test.js", "scripts/verificar-laboratorio.js", "docs/matriz-pruebas-laboratorio.md"]) {
  assert.ok(files.includes(required), required);
}
console.log("Manifiesto comprobado:", files.length, "archivos");
console.log(files.sort().join("\n"));
