require("dotenv").config({ quiet: true });
const assert = require("node:assert/strict");
const { existsSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
const { chromium } = require("playwright");

const executablePath = [process.env.CHINOOK_CHROMIUM,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].filter(Boolean).find(existsSync);

function credentials(role) {
  const username = process.env["LAB_" + role + "_USERNAME"];
  const password = process.env["LAB_" + role + "_PASSWORD"];
  assert.ok(username && password, "Configure las cuentas del laboratorio");
  return { username, password };
}

async function login(page, port, role) {
  await page.goto("http://127.0.0.1:" + port, { waitUntil: "domcontentloaded" });
  const { username, password } = credentials(role);
  const form = page.locator("#form-acceso");
  await form.locator('input[name="username"]').fill(username);
  await form.locator('input[name="password"]').fill(password);
  await form.locator('button[type="submit"]').click();
  await page.locator("#app-panel").waitFor({ state: "visible" });
  assert.match(await page.locator("#identidad-sesion").textContent(), new RegExp(role + "$"));
}

const menu = (page, section) => page.locator('nav button[data-section="' + section + '"]');
const card = (page, id) => page.locator(".error-lab-card").filter({ has: page.getByRole("heading", { name: new RegExp("^" + id + " ·") }) });
async function completed(target) {
  await target.locator('[data-state="Completado"],[data-state="Fallido"]').waitFor({ timeout: 40000 });
  const state = await target.locator(".error-lab-state").textContent();
  if (state !== "Completado") throw new Error(await target.locator("h3").textContent() + " falló: " + await target.locator("pre").textContent());
  const output = JSON.parse(await target.locator("pre").textContent());
  const results = output.observado;
  assert.ok(Array.isArray(results) && results.length > 0);
  for (const response of results) {
    assert.match(response["X-Request-Id"], /^[0-9a-f-]{36}$/);
    if (response.http >= 400) assert.equal(response.requestId, response["X-Request-Id"]);
  }
  return output;
}

async function outage(browser) {
  const args = ["compose", "-p", "chinook-persistencia67", "-f", "docker-compose.yml", "-f", "docker-compose.persistence.yml"];
  const compose = rest => execFileSync("docker", [...args, ...rest], { encoding: "utf8", timeout: 45000, stdio: ["ignore", "pipe", "pipe"] }).trim();
  const postgres = compose(["ps", "-q", "postgres"]);
  assert.ok(postgres, "El proyecto aislado debe estar activo.");
  const pgState = () => execFileSync("docker", ["inspect", "--format", "{{.State.Health.Status}}", postgres], { encoding: "utf8" }).trim();
  assert.equal(pgState(), "healthy");
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.name));
  await login(page, 3003, "ADMIN");
  await menu(page, "gestion-errores").click();
  const target = card(page, "BD-04");
  const button = target.getByRole("button", { name: "Registrar comprobación" });
  await button.click();
  await target.locator("pre").filter({ hasText: /Detenga solo PostgreSQL/ }).waitFor();
  try {
    compose(["stop", "-t", "5", "postgres"]);
    await button.click();
    await target.locator("pre").filter({ hasText: /Restablezca PostgreSQL/ }).waitFor();
  } finally {
    compose(["start", "postgres"]);
    const deadline = Date.now() + 30000;
    while (pgState() !== "healthy") {
      if (Date.now() > deadline) throw new Error("PostgreSQL aislado no quedó saludable.");
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  }
  await button.click();
  const output = await completed(target);
  assert.deepEqual(output.observado.map(row => row.http), [200, 503, 200]);
  assert.deepEqual(output.observado.map(row => row.express), [200, 200, 200]);
  assert.deepEqual(output.observado.map(row => row.disponibilidadPostgreSQL), [200, 503, 200]);
  assert.ok(output.registrosTécnicos.some(row => row.code === "DATABASE_UNAVAILABLE"));
  assert.deepEqual(errors, []);
  console.log("NAVEGADOR BD-04", output.observado[1]["X-Request-Id"], "200 → 503 → 200");
  await page.close();
}

async function verify() {
  assert.ok(executablePath, "Configure CHINOOK_CHROMIUM o instale Chrome/Edge localmente.");
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1360, height: 950 } });
    const javascript = [];
    page.on("pageerror", error => javascript.push(error.name));
    await login(page, 3002, "ADMIN");
    for (const section of ["clientes", "catalogo", "facturas", "laboratorio", "gestion-errores"]) {
      await menu(page, section).click();
      assert.ok(await page.locator("#" + section).isVisible());
    }
    const summary = page.locator("[data-lab-summary]");
    assert.match(await summary.textContent(), /Pendientes 14/);
    await page.getByRole("button", { name: "Comprobar disponibilidad" }).click();
    await page.locator("[data-lab-dependency-result]").filter({ hasText: /NORMAL/ }).waitFor();
    const ids = ["HTTP-400", "HTTP-401", "HTTP-403", "HTTP-404", "HTTP-409", "HTTP-429", "HTTP-500",
      "HTTP-502", "HTTP-503", "HTTP-504", "BD-01", "BD-02", "BD-03"];
    let uuid;
    for (const id of ids) {
      const target = card(page, id);
      if (id === "HTTP-403") {
        await target.getByRole("button", { name: "Usar cuenta consultora" }).click();
        const { username, password } = credentials("CONSULTOR");
        const form = target.locator("[data-reader-form]");
        await form.locator('input[name="username"]').fill(username);
        await form.locator('input[name="password"]').fill(password);
        await form.getByRole("button", { name: "Comprobar 403" }).click();
      } else await target.getByRole("button", { name: "Ejecutar", exact: true }).click();
      const output = await completed(target);
      assert.ok(output.registrosTécnicos.every(records => Array.isArray(records) && records.length > 0));
      uuid = output.observado[0]["X-Request-Id"];
      console.log("NAVEGADOR", id, output.observado[0].http, uuid);
    }
    assert.match(await summary.textContent(), /Satisfactorios 13 · Fallidos 0 · Pendientes 1/);
    const logForm = page.locator("[data-log-form]");
    await logForm.locator('input[name="requestId"]').fill(uuid);
    await logForm.getByRole("button", { name: "Consultar registros" }).click();
    await page.locator("[data-log-rows] tr").first().waitFor();
    assert.ok(await page.locator("[data-log-rows]").getByText(uuid, { exact: true }).count() > 0);
    await page.getByRole("button", { name: "Cerrar sesión" }).click();
    await page.locator("#acceso").waitFor({ state: "visible" });
    await login(page, 3002, "CONSULTOR");
    assert.equal(await menu(page, "gestion-errores").isVisible(), false);
    assert.equal(await menu(page, "laboratorio").isVisible(), false);
    await menu(page, "facturas").click();
    await page.getByRole("button", { name: "Ver detalle" }).first().click();
    await page.locator("#panel-detalle-factura").waitFor({ state: "visible" });
    assert.equal(await page.locator("#btn-nueva-factura").isVisible(), false);
    assert.equal(await page.locator("#btn-simular-cobro").isVisible(), false);
    assert.deepEqual(await page.evaluate(() => [...Object.keys(localStorage), ...Object.keys(sessionStorage)]), []);
    assert.deepEqual(javascript, []);
    if (process.argv.includes("--outage")) await outage(browser);
    console.log("NAVEGADOR aprobado: roles, sesión, navegación, escenarios y filtros; errores JavaScript: 0.");
  } finally {
    await browser.close();
  }
}
verify().catch(error => {
  const secrets = [process.env.LAB_ADMIN_PASSWORD, process.env.LAB_CONSULTOR_PASSWORD].filter(Boolean);
  const message = secrets.reduce((value, secret) => value.split(secret).join("[redactado]"), error.message);
  console.error("Verificación de navegador incompleta:", message.replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[redactado]"));
  process.exitCode = 1;
});
