const { InvoiceService } = require("./invoiceService");
const { log, errorFields } = require("../infrastructure/logger");
const { postgresFailure } = require("../infrastructure/postgres/postgresErrorMapper");
const { ConflictError, DomainError, INTERNAL_ERROR_MESSAGE, NotFoundError, ValidationError } = require("../domain/errors");

class InjectedFailure extends Error {
  constructor() { super("FALLO_INYECTADO_DESPUES_DE_INSERTAR_DETALLES"); this.name = "InjectedFailure"; }
}

const TEST_CUSTOMER = 1;
const MISSING_CUSTOMER = 999999;

function cents(value) { return Math.round(Number(value) * 100); }

// Verifica ACID ejecutando el código real de facturación (InvoiceService,
// InvoiceMutationService, repositorios y TransactionManager), no SQL paralelo.
class AcidVerificationService {
  constructor({ transactionManager, customers, tracks, invoices, payments, invoiceService, invoiceMutations, invoicePayments }) {
    this.transactionManager = transactionManager;
    this.customers = customers;
    this.tracks = tracks;
    this.invoices = invoices;
    this.payments = payments;
    this.invoiceService = invoiceService;
    this.invoiceMutations = invoiceMutations;
    this.invoicePayments = invoicePayments;
  }

  // A — Atomicidad: InvoiceService.create real; el repositorio falla justo después de
  // insertar cabecera y detalles. El TransactionManager debe revertir ambos.
  async verifyAtomicity() {
    let invoiceId = null;
    const base = this.invoices;
    const failingInvoices = Object.create(base);
    failingInvoices.insert = async (tx, data) => {
      const row = await base.insert(tx, data);
      invoiceId = row.InvoiceId;
      return row;
    };
    failingInvoices.insertLines = async (tx, id, lines) => {
      await base.insertLines(tx, id, lines);
      throw new InjectedFailure();
    };

    const service = new InvoiceService({
      transactionManager: this.transactionManager, customers: this.customers,
      tracks: this.tracks, invoices: failingInvoices,
    });

    let rolledBack = false;
    try {
      await service.create({ clienteId: TEST_CUSTOMER, detalles: [{ trackId: 1, cantidad: 1 }, { trackId: 2, cantidad: 2 }] });
    } catch (error) {
      if (!(error instanceof InjectedFailure)) throw error;
      rolledBack = true;
    }
    const persisted = invoiceId ? await base.countPersisted(invoiceId) : { invoices: 0, lines: 0 };

    return {
      operacion: "InvoiceService.create con fallo después de insertar detalles",
      codigoVerificado: "InvoiceService.create → PostgresTransactionManager.run",
      falloSimulado: rolledBack, transaccion: rolledBack ? "ROLLBACK" : "COMMIT",
      facturaTemporalId: invoiceId,
      facturasPersistidas: persisted.invoices, detallesPersistidos: persisted.lines,
      atomicidadComprobada: rolledBack && invoiceId !== null && persisted.invoices === 0 && persisted.lines === 0,
    };
  }

  // C — Consistencia en dos capas (caso de uso y PostgreSQL) para dos reglas:
  // el cliente debe existir (clave foránea) y la cantidad debe ser mayor que cero (CHECK).
  async verifyConsistency() {
    const before = await this.invoices.countAll();

    let serviceRejected = false;
    let serviceMessage = null;
    try {
      await this.invoiceService.create({ clienteId: MISSING_CUSTOMER, detalles: [{ trackId: 1, cantidad: 1 }] });
    } catch (error) {
      if (!(error instanceof NotFoundError)) throw error;
      serviceRejected = true;
      serviceMessage = error.publicMessage;
    }

    // Saltando la validación del servicio, la base de datos debe rechazarlo igualmente.
    let foreignKeyRejected = false;
    let foreignKeyClassification = null;
    try {
      await this.transactionManager.run(tx =>
        this.invoices.insert(tx, { customerId: MISSING_CUSTOMER, customer: {}, total: "0.99" }));
    } catch (error) {
      if (error.code !== "23503") throw error;
      foreignKeyRejected = true;
      const classification = postgresFailure(error);
      foreignKeyClassification = { sqlState: error.code, status: classification.statusCode, code: classification.code };
    }

    // Cantidad cero: la rechaza el caso de uso...
    let quantityServiceRejected = false;
    let quantityServiceMessage = null;
    try {
      await this.invoiceService.create({ clienteId: TEST_CUSTOMER, detalles: [{ trackId: 1, cantidad: 0 }] });
    } catch (error) {
      if (!(error instanceof ValidationError)) throw error;
      quantityServiceRejected = true;
      quantityServiceMessage = error.publicMessage;
    }

    // ...y, saltando la validación, también el CHECK de PostgreSQL. La cabecera
    // insertada en la misma transacción se revierte junto con el detalle inválido.
    let checkRejected = false;
    let checkClassification = null;
    try {
      await this.transactionManager.run(async (tx) => {
        const customer = await this.customers.findById(TEST_CUSTOMER, tx);
        const invoice = await this.invoices.insert(tx, { customerId: TEST_CUSTOMER, customer, total: "0.00" });
        await this.invoices.insertLines(tx, invoice.InvoiceId, [{ trackId: 1, quantity: 0, priceCents: 99 }]);
      });
    } catch (error) {
      if (error.code !== "23514") throw error;
      checkRejected = true;
      const classification = postgresFailure(error);
      checkClassification = { sqlState: error.code, status: classification.statusCode, code: classification.code };
    }

    const after = await this.invoices.countAll();
    const orphaned = await this.invoices.countWithoutCustomer();

    return {
      prueba: "Consistencia", clienteInexistente: MISSING_CUSTOMER,
      codigoVerificado: "InvoiceService.create, InvoiceRepository.insert e insertLines",
      validacionServicio: serviceRejected, mensajeServicio: serviceMessage,
      restriccion: "Clave foránea Invoice.CustomerId → Customer", restriccionDetectada: foreignKeyRejected,
      clasificacionClaveForanea: foreignKeyClassification,
      cantidadCero: {
        validacionServicio: quantityServiceRejected, mensajeServicio: quantityServiceMessage,
        restriccion: "CHECK InvoiceLine.Quantity > 0", restriccionDetectada: checkRejected,
        clasificacion: checkClassification,
      },
      transaccion: "ROLLBACK", facturasAntes: before, facturasDespues: after, facturasHuerfanas: orphaned,
      consistente: serviceRejected && foreignKeyRejected && quantityServiceRejected && checkRejected
        && before === after && orphaned === 0,
    };
  }

  // I — Aislamiento: dos usuarios editan a la vez líneas distintas de la misma factura
  // con InvoiceMutationService.editLine. Sin el bloqueo FOR UPDATE, cada transacción
  // recalcularía el total sin ver la otra edición y se perdería una actualización.
  async verifyIsolation() {
    const invoice = await this.invoiceService.create({
      clienteId: TEST_CUSTOMER, detalles: [{ trackId: 1, cantidad: 1 }, { trackId: 2, cantidad: 1 }],
    });
    try {
      const detail = await this.invoices.findDetail(invoice.facturaId);
      const [lineA, lineB] = detail.lines.map(line => line.InvoiceLineId);
      const rounds = [[2, 3], [4, 5], [3, 6], [5, 2], [6, 4]];
      const timeline = [];

      for (const [quantityA, quantityB] of rounds) {
        const timed = async (user, lineId, quantity) => {
          const start = Date.now();
          const result = await this.invoiceMutations.editLine(invoice.facturaId, { detalleId: lineId, cantidad: quantity });
          return { usuario: user, detalleId: lineId, cantidad: quantity, estado: result.transaccion, duracionMs: Date.now() - start };
        };
        timeline.push(await Promise.all([timed("A", lineA, quantityA), timed("B", lineB, quantityB)]));
      }

      const final = await this.invoices.countTotalMismatches(invoice.facturaId);
      const finalDetail = await this.invoices.findDetail(invoice.facturaId);
      const [lastA, lastB] = timeline[timeline.length - 1];
      const quantities = finalDetail.lines.map(line => line.Quantity);

      return {
        prueba: "Aislamiento", facturaTemporal: invoice.facturaId,
        codigoVerificado: "InvoiceMutationService.editLine (bloqueo de fila)",
        recursoCompartido: `Total de la factura ${invoice.facturaId}`,
        rondasConcurrentes: rounds.length,
        usuarioA: lastA, usuarioB: lastB,
        cantidadesFinales: quantities,
        totalFinal: final.Total, totalSegunDetalles: final.TotalDetalles,
        aislamientoComprobado:
          cents(final.Total) === cents(final.TotalDetalles)
          && quantities[0] === lastA.cantidad && quantities[1] === lastB.cantidad,
      };
    } finally {
      try { await this.invoiceMutations.delete(invoice.facturaId); }
      catch (error) { log("error", "database.verification.cleanup_failure", errorFields(error)); }
    }
  }

  // I — Aislamiento con dos clientes: A y B intentan cobrar la MISMA factura a la vez
  // (equivalente a "comprar la última unidad"). El bloqueo FOR UPDATE serializa los
  // cobros y la restricción UNIQUE respalda la regla: debe quedar exactamente un pago.
  async verifyConcurrentPayment() {
    const invoice = await this.invoiceService.create({
      clienteId: TEST_CUSTOMER, detalles: [{ trackId: 3, cantidad: 1 }],
    });
    const invoiceId = invoice.facturaId;
    try {
      const attempt = async (client) => {
        const start = Date.now();
        try {
          const result = await this.invoicePayments.pay(invoiceId);
          return { cliente: client, estado: "COMMIT", codigoHttp: 200, mensaje: `Cobro aprobado (${result.pago.codigo})`, duracionMs: Date.now() - start };
        } catch (error) {
          const known = error instanceof DomainError;
          return {
            cliente: client, estado: error instanceof ConflictError ? "RECHAZADO" : "ERROR",
            codigoHttp: known ? error.statusCode : 500,
            mensaje: known ? error.publicMessage : INTERNAL_ERROR_MESSAGE, duracionMs: Date.now() - start,
          };
        }
      };
      const [clientA, clientB] = await Promise.all([attempt("A"), attempt("B")]);
      const attempts = [clientA, clientB];
      const recorded = await this.payments.countByInvoice(invoiceId);
      const commits = attempts.filter(a => a.estado === "COMMIT").length;
      const rejected = attempts.filter(a => a.estado === "RECHAZADO").length;

      return {
        prueba: "Cobro concurrente", facturaTemporal: invoiceId, monto: invoice.total,
        codigoVerificado: "InvoicePaymentService.pay (bloqueo de fila y restricción de pago único)",
        recursoCompartido: `Factura ${invoiceId} pendiente de cobro`,
        clienteA: clientA, clienteB: clientB, pagosRegistrados: recorded,
        observacion: attempts.some(a => a.estado === "ERROR")
          ? "El proveedor de pagos no respondió: recupéralo y repite la verificación" : null,
        cobroUnico: commits === 1 && rejected === 1 && recorded === 1,
      };
    } finally {
      try {
        await this.transactionManager.run(async (tx) => {
          await this.payments.deleteByInvoice(tx, invoiceId);
          await this.invoices.delete(tx, invoiceId);
        });
      } catch (error) { log("error", "database.verification.cleanup_failure", errorFields(error)); }
    }
  }
}

module.exports = { AcidVerificationService };
