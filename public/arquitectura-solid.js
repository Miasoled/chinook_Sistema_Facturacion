(() => {
  const panel = document.createElement("section");
  panel.className = "panel panel-acid";
  panel.innerHTML = `
    <h3>Principios SOLID en la arquitectura</h3>
    <p>
      La evidencia se obtiene en tiempo de ejecución de los objetos que atienden la facturación:
      sus métodos públicos, los contratos que exige cada servicio y la implementación inyectada.
    </p>
    <button type="button" class="btn-primary">Verificar principios SOLID</button>
    <output class="resultado-patrones" aria-live="polite"></output>
  `;
  document.getElementById("panel-pruebas").append(panel);

  const boton = panel.querySelector("button");
  const salida = panel.querySelector("output");

  function texto(etiqueta, valor) {
    const parrafo = document.createElement("p");
    const negrita = document.createElement("strong");
    negrita.textContent = `${etiqueta}: `;
    const contenido = document.createElement("span");
    contenido.textContent = String(valor);
    parrafo.append(negrita, contenido);
    return parrafo;
  }

  function mostrar(datos) {
    salida.replaceChildren();
    const titulo = document.createElement("h4");
    titulo.textContent = "Principios aplicados";
    salida.appendChild(titulo);

    datos.principios.forEach((principio) => {
      const tarjeta = document.createElement("article");
      tarjeta.className = "evento-patron";
      const nombre = document.createElement("strong");
      nombre.textContent = `${principio.codigo} — ${principio.nombre}`;
      const descripcion = document.createElement("p");
      descripcion.textContent = principio.aplicacion;
      const lista = document.createElement("ul");
      principio.evidencia.forEach((item) => {
        const elemento = document.createElement("li");
        elemento.textContent = item;
        lista.appendChild(elemento);
      });
      tarjeta.append(nombre, descripcion, lista);
      salida.appendChild(tarjeta);
    });

    const reporte = datos.reporte;
    const subtitulo = document.createElement("h4");
    subtitulo.textContent = "Notificaciones emitidas";
    salida.appendChild(subtitulo);
    salida.appendChild(texto("Contrato", reporte.contrato));
    salida.appendChild(texto("Implementaciones", reporte.implementaciones.join(", ")));
    salida.appendChild(texto("Sustitución observada", reporte.sustitucionObservada ? "Sí" : "Pendiente: registra o cobra una factura"));
    reporte.notificaciones.slice(0, 6).forEach((item) => {
      salida.appendChild(texto(`${item.canal} · factura ${item.facturaId}`, item.mensaje));
    });
  }

  async function consultar() {
    boton.disabled = true;
    salida.textContent = "Consultando arquitectura...";
    try {
      const respuesta = await solicitarApi("/api/arquitectura/solid");
      if (!respuesta.ok) throw await leerErrorApi(respuesta, "No se pudo consultar la arquitectura");
      const datos = await respuesta.json();
      if (!Array.isArray(datos.principios) || !Array.isArray(datos.reporte?.notificaciones)) {
        throw new TypeError("La respuesta SOLID no tiene el formato esperado");
      }
      mostrar(datos);
    } catch (error) {
      console.error("Error al consultar SOLID:", error);
      salida.textContent = error.message;
    } finally {
      boton.disabled = false;
    }
  }

  boton.addEventListener("click", () => consultar().catch(console.error));
})();
