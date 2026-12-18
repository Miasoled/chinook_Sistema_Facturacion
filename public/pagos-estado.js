(() => {
  const panel = document.createElement("section");
  panel.className = "panel panel-acid";
  panel.innerHTML = `
    <h3>Canal de pagos — Adapter y Circuit Breaker</h3>
    <p>
      Los cobros se hacen desde <strong>Facturación → Ver detalle → Cobrar factura</strong>.
      El Adapter traduce el cobro a la API del proveedor externo y el Circuit Breaker
      deja de llamarlo tras 3 fallos seguidos. Simula una caída, intenta cobrar una
      factura y observa cómo cambia el estado.
    </p>
    <div class="acid-acciones">
      <button type="button" class="btn-danger" data-disponible="false">Simular proveedor caído</button>
      <button type="button" class="btn-secondary" data-disponible="true">Recuperar proveedor</button>
      <button type="button" class="btn-secondary" data-estado>Consultar estado</button>
    </div>
    <output class="resultado-acid" aria-live="polite"></output>
  `;
  document.getElementById("panel-pruebas").append(panel);

  const salida = panel.querySelector("output");
  const botones = [...panel.querySelectorAll("button")];
  const botonesProveedor = botones.filter((b) => b.dataset.disponible !== undefined);

  function disponibilidad(proveedor) {
    if (proveedor?.available === undefined) return "No consultado";
    return proveedor.available ? "Sí" : "No";
  }

  function mostrar(datos, mensaje, error) {
    salida.replaceChildren();
    const titulo = document.createElement("h4");
    titulo.textContent = mensaje;
    salida.appendChild(titulo);

    const circuito = datos.circuitBreaker;
    const proveedor = datos.proveedor;
    [
      ["Estado Circuit Breaker", circuito?.estado ?? "No disponible"],
      ["Fallos acumulados", `${circuito?.fallos ?? "--"} de ${circuito?.umbral ?? "--"}`],
      ["Proveedor disponible", disponibilidad(proveedor)],
      ["Solicitudes recibidas por el proveedor", proveedor?.requestsReceived ?? "--"],
    ].forEach(([etiqueta, valor]) => {
      const linea = document.createElement("p");
      const nombre = document.createElement("strong");
      nombre.textContent = `${etiqueta}: `;
      const contenido = document.createElement("span");
      contenido.textContent = String(valor);
      linea.append(nombre, contenido);
      salida.appendChild(linea);
    });

    if (Array.isArray(circuito?.historial)) {
      const encabezado = document.createElement("h4");
      encabezado.textContent = "Historial de estados";
      salida.appendChild(encabezado);
      circuito.historial.slice(0, 10).forEach((evento) => {
        const linea = document.createElement("p");
        linea.textContent = `${evento.estado} — ${evento.mensaje}`;
        salida.appendChild(linea);
      });
    }
    salida.classList.toggle("error", Boolean(error));
  }

  async function ejecutar(accion) {
    botones.forEach((b) => { b.disabled = true; });
    salida.textContent = "Consultando canal de pagos...";
    try {
      let mensaje = "Estado actual del canal de pagos";
      let fallo = false;
      if (accion !== undefined) {
        const respuesta = await solicitarApi("/api/verificaciones/proveedor", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ available: accion }),
        });
        fallo = !respuesta.ok;
        if (fallo) {
          mensaje = (await leerErrorApi(respuesta, "No se pudo configurar el proveedor")).message;
        } else {
          const datos = await respuesta.json();
          mensaje = datos.mensaje || "Proveedor actualizado";
        }
      }
      const respuesta = await solicitarApi("/api/pagos/estado");
      if (!respuesta.ok) throw await leerErrorApi(respuesta, "No se pudo consultar el estado de pagos");
      const estado = await respuesta.json();
      mostrar(estado, mensaje, fallo);
    } catch (error) {
      console.error(error);
      salida.textContent = error.message;
      salida.classList.add("error");
    } finally {
      botones.forEach((b) => { b.disabled = false; });
      if (!verificacionesHabilitadas) botonesProveedor.forEach((b) => { b.disabled = true; });
    }
  }

  let verificacionesHabilitadas = true;
  botonesProveedor.forEach((boton) => {
    boton.addEventListener("click", () => ejecutar(boton.dataset.disponible === "true").catch(console.error));
  });
  panel.querySelector("[data-estado]").addEventListener("click", () => ejecutar().catch(console.error));

  document.addEventListener("chinook:sesion", () => {
    if (!esAdministrador()) return;
    solicitarApi("/api/configuracion")
      .then(async (r) => {
        if (!r.ok) throw await leerErrorApi(r, "No se pudo consultar la configuración");
        return r.json();
      })
      .then((config) => {
        verificacionesHabilitadas = Boolean(config.verificacionesHabilitadas);
        if (!verificacionesHabilitadas) botonesProveedor.forEach((b) => { b.disabled = true; });
      })
      .catch(console.error);
  });
})();
