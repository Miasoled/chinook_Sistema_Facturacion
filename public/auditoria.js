(() => {
  const panel = document.createElement("section");
  panel.className = "panel panel-acid";
  panel.innerHTML = `
    <h3>Auditoría de facturación — Proxy y Observer</h3>
    <p>
      Toda operación de facturación (registrar, editar, eliminar y cobrar) pasa por el Proxy.
      Cuando la transacción hace COMMIT, los observadores de auditoría y notificación reaccionan;
      si la operación es rechazada, el Proxy deja constancia del motivo.
    </p>
    <button type="button" class="btn-primary">Actualizar auditoría</button>
    <output class="resultado-patrones" aria-live="polite"></output>
  `;
  document.getElementById("panel-pruebas").append(panel);

  const boton = panel.querySelector("button");
  const salida = panel.querySelector("output");

  async function cargar() {
    boton.disabled = true;
    salida.textContent = "Consultando auditoría...";
    try {
      const respuesta = await solicitarApi("/api/auditoria");
      if (!respuesta.ok) throw await leerErrorApi(respuesta, "No fue posible consultar la auditoría");
      const datos = await respuesta.json();
      if (!Array.isArray(datos.eventos)) throw new TypeError("La respuesta de auditoría no es válida");

      salida.replaceChildren();
      const suscripciones = document.createElement("p");
      suscripciones.textContent = "Suscriptores: " + datos.suscripciones
        .map((s) => `${s.evento} (${s.suscriptores})`).join(", ");
      salida.appendChild(suscripciones);

      if (datos.eventos.length === 0) {
        salida.appendChild(document.createTextNode("Todavía no hay operaciones. Registra, edita o cobra una factura."));
        return;
      }

      const titulo = document.createElement("h4");
      titulo.textContent = `${datos.total} eventos registrados`;
      salida.appendChild(titulo);

      datos.eventos.forEach((evento) => {
        const elemento = document.createElement("article");
        elemento.className = "evento-patron";
        const tipo = document.createElement("strong");
        tipo.textContent = evento.facturaId ? `${evento.tipo} · factura ${evento.facturaId}` : evento.tipo;
        const mensaje = document.createElement("p");
        mensaje.textContent = evento.mensaje;
        const fecha = document.createElement("small");
        fecha.textContent = new Date(evento.fecha).toLocaleString("es-EC");
        elemento.append(tipo, mensaje, fecha);
        salida.appendChild(elemento);
      });
    } catch (error) {
      console.error(error);
      salida.textContent = error.message;
    } finally {
      boton.disabled = false;
    }
  }

  boton.addEventListener("click", () => cargar().catch(console.error));
  document.querySelector('[data-section="laboratorio"]')
    .addEventListener("click", () => cargar().catch(console.error));
})();
