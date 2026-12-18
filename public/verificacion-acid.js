(() => {
  const panel = document.createElement("section");
  panel.className = "panel panel-acid";
  panel.innerHTML = `
    <h3>Verificación ACID sobre la facturación real</h3>
    <p>
      Cada verificación ejecuta los mismos servicios que usa la facturación
      (InvoiceService, InvoiceMutationService y el gestor de transacciones de PostgreSQL)
      con facturas temporales que se eliminan al terminar.
    </p>
    <div class="acid-acciones">
      <button type="button" class="btn-primary" data-prueba="atomicidad">Atomicidad (ROLLBACK)</button>
      <button type="button" class="btn-primary" data-prueba="consistencia">Consistencia</button>
      <button type="button" class="btn-primary" data-prueba="aislamiento">Aislamiento: ediciones simultáneas</button>
      <button type="button" class="btn-primary" data-prueba="cobro-concurrente">Aislamiento: dos clientes cobran la misma factura</button>
    </div>
    <p class="nota-durabilidad">
      <strong>Durabilidad:</strong> toda factura, edición o cobro confirmado con COMMIT
      sigue disponible al reiniciar la aplicación o el contenedor de PostgreSQL.
    </p>
    <output class="resultado-acid" aria-live="polite"></output>
  `;
  document.getElementById("panel-pruebas").append(panel);

  const botones = [...panel.querySelectorAll("[data-prueba]")];
  const salida = panel.querySelector("output");

  function mostrar(titulo, campos, correcto) {
    salida.replaceChildren();
    const encabezado = document.createElement("h4");
    encabezado.textContent = titulo;
    salida.appendChild(encabezado);
    campos.forEach(([nombre, valor]) => {
      const linea = document.createElement("p");
      const etiqueta = document.createElement("strong");
      etiqueta.textContent = `${nombre}: `;
      const contenido = document.createElement("span");
      contenido.textContent = String(valor ?? "--");
      linea.append(etiqueta, contenido);
      salida.appendChild(linea);
    });
    salida.classList.toggle("error", !correcto);
  }

  const siNo = (valor) => (valor ? "Sí" : "No");

  const formatos = {
    atomicidad: (r) => [
      r.atomicidadComprobada ? "Atomicidad comprobada" : "La verificación de atomicidad falló",
      [
        ["Código verificado", r.codigoVerificado],
        ["Operación", r.operacion],
        ["Fallo inyectado", siNo(r.falloSimulado)],
        ["Transacción", r.transaccion],
        ["Factura temporal", r.facturaTemporalId],
        ["Facturas persistidas", r.facturasPersistidas],
        ["Detalles persistidos", r.detallesPersistidos],
        ["Resultado", r.atomicidadComprobada ? "No quedaron registros parciales" : "Quedaron registros parciales"],
      ],
      r.atomicidadComprobada,
    ],
    consistencia: (r) => [
      r.consistente ? "Consistencia comprobada" : "La verificación de consistencia falló",
      [
        ["Código verificado", r.codigoVerificado],
        ["Cliente inexistente", r.clienteInexistente],
        ["Rechazado por el caso de uso", `${siNo(r.validacionServicio)} — ${r.mensajeServicio ?? ""}`],
        ["Restricción de base de datos", r.restriccion],
        ["Rechazado por PostgreSQL", siNo(r.restriccionDetectada)],
        ["Cantidad cero rechazada por el caso de uso", `${siNo(r.cantidadCero.validacionServicio)} — ${r.cantidadCero.mensajeServicio ?? ""}`],
        ["Restricción de base de datos", r.cantidadCero.restriccion],
        ["Rechazado por PostgreSQL", siNo(r.cantidadCero.restriccionDetectada)],
        ["Facturas antes / después", `${r.facturasAntes} / ${r.facturasDespues}`],
        ["Facturas huérfanas", r.facturasHuerfanas],
      ],
      r.consistente,
    ],
    aislamiento: (r) => [
      r.aislamientoComprobado ? "Aislamiento comprobado" : "La verificación de aislamiento falló",
      [
        ["Código verificado", r.codigoVerificado],
        ["Recurso compartido", r.recursoCompartido],
        ["Rondas de ediciones simultáneas", r.rondasConcurrentes],
        ["Última edición de A", `detalle ${r.usuarioA.detalleId} → ${r.usuarioA.cantidad} (${r.usuarioA.estado}, ${r.usuarioA.duracionMs} ms)`],
        ["Última edición de B", `detalle ${r.usuarioB.detalleId} → ${r.usuarioB.cantidad} (${r.usuarioB.estado}, ${r.usuarioB.duracionMs} ms)`],
        ["Cantidades finales", r.cantidadesFinales.join(", ")],
        ["Total guardado", `$${r.totalFinal}`],
        ["Total según detalles", `$${r.totalSegunDetalles}`],
        ["Resultado", r.aislamientoComprobado ? "Ninguna actualización se perdió" : "Se perdió una actualización"],
      ],
      r.aislamientoComprobado,
    ],
    "cobro-concurrente": (r) => [
      r.cobroUnico ? "Cobro concurrente controlado" : "La verificación de cobro concurrente falló",
      [
        ["Código verificado", r.codigoVerificado],
        ["Recurso compartido", r.recursoCompartido],
        ["Cliente A", `${r.clienteA.estado} (HTTP ${r.clienteA.codigoHttp}, ${r.clienteA.duracionMs} ms) — ${r.clienteA.mensaje}`],
        ["Cliente B", `${r.clienteB.estado} (HTTP ${r.clienteB.codigoHttp}, ${r.clienteB.duracionMs} ms) — ${r.clienteB.mensaje}`],
        ["Pagos registrados", r.pagosRegistrados],
        ["Control aplicado", "El segundo cobro espera el bloqueo de fila y, al obtenerlo, ve que ya existe un pago"],
        ...(r.observacion ? [["Observación", r.observacion]] : []),
        ["Resultado", r.cobroUnico ? "La factura se cobró exactamente una vez" : "Resultado incorrecto"],
      ],
      r.cobroUnico,
    ],
  };

  async function verificar(tipo) {
    botones.forEach((b) => { b.disabled = true; });
    salida.classList.remove("error");
    salida.textContent = `Ejecutando verificación de ${tipo}...`;
    try {
      const respuesta = await solicitarApi(`/api/verificaciones/${tipo}`, { method: "POST" });
      if (!respuesta.ok) throw await leerErrorApi(respuesta, "No se pudo completar la verificación");
      const datos = await respuesta.json();
      mostrar(...formatos[tipo](datos.resultado));
    } catch (error) {
      console.error(error);
      salida.textContent = `Error: ${error.message}`;
      salida.classList.add("error");
    } finally {
      botones.forEach((b) => { b.disabled = false; });
    }
  }

  botones.forEach((boton) => {
    boton.addEventListener("click", () => verificar(boton.dataset.prueba).catch(console.error));
  });

  document.addEventListener("chinook:sesion", () => {
    if (!esAdministrador()) return;
    solicitarApi("/api/configuracion")
      .then(async (r) => {
        if (!r.ok) throw await leerErrorApi(r, "No se pudo consultar la configuración");
        return r.json();
      })
      .then((config) => {
        if (config.verificacionesHabilitadas) return;
        botones.forEach((b) => { b.disabled = true; });
        salida.textContent = "Las verificaciones ACID están deshabilitadas (ENABLE_VERIFICATIONS distinto de true).";
      })
      .catch(console.error);
  });
})();
