// Composition root: aquí se conectan los detalles concretos (PostgreSQL, HTTP, consola)
// con los casos de uso. Ningún servicio crea sus propias dependencias (DIP).
const { pool } = require("./db");
const { readPaymentTimeout } = require("./config/payment");
const { UserRepository } = require("./infrastructure/postgres/userRepository");
const passwords = require("./infrastructure/passwords");
const { createAccessTokens } = require("./infrastructure/accessTokens");
const { AuthService } = require("./services/authService");
const { PostgresTransactionManager } = require("./infrastructure/postgres/transactionManager");
const { CustomerRepository } = require("./infrastructure/postgres/customerRepository");
const { TrackRepository } = require("./infrastructure/postgres/trackRepository");
const { InvoiceRepository } = require("./infrastructure/postgres/invoiceRepository");
const { PaymentRepository } = require("./infrastructure/postgres/paymentRepository");
const { PaymentProviderClient } = require("./infrastructure/paymentProviderClient");
const { ConsoleNotifier, MemoryNotifier } = require("./infrastructure/notifiers");
const { InvoiceService } = require("./services/invoiceService");
const { InvoiceMutationService } = require("./services/invoiceMutationService");
const { InvoicePaymentService } = require("./services/invoicePaymentService");
const { NotificationService } = require("./services/notificationService");
const { AcidVerificationService } = require("./services/acidVerificationService");
const { InvoiceProxy } = require("./patterns/invoiceProxy");
const { InvoiceObserver } = require("./patterns/invoiceObserver");
const { PaymentAdapter } = require("./patterns/paymentAdapter");
const { CircuitBreaker } = require("./patterns/circuitBreaker");
const { createCustomerController } = require("./controllers/customerController");
const { createTrackController } = require("./controllers/trackController");
const { createInvoiceController } = require("./controllers/invoiceController");
const { createPaymentController } = require("./controllers/paymentController");
const { createAuditController } = require("./controllers/auditController");
const { createArchitectureController } = require("./controllers/architectureController");
const { createVerificationController } = require("./controllers/verificationController");
const { createOAuthConfig } = require("./config/oauth");
const { Auth0Service } = require("./services/auth0Service");

// Infraestructura
const transactionManager = new PostgresTransactionManager(pool);
const customers = new CustomerRepository(pool);
const tracks = new TrackRepository(pool);
const invoices = new InvoiceRepository(pool);
const payments = new PaymentRepository(pool);
const paymentBaseUrl = process.env.PAYMENT_SERVICE_URL || "http://external-service:3001";
const paymentTimeout = readPaymentTimeout(process.env);
const providerAdmin = new PaymentProviderClient(paymentBaseUrl, fetch, paymentTimeout);

// Pagos: Adapter envuelto por el Circuit Breaker (misma interfaz pay()).
const paymentAdapter = new PaymentAdapter(paymentBaseUrl, fetch, paymentTimeout);
const circuitBreaker = new CircuitBreaker(paymentAdapter, { umbral: 3, tiempoRecuperacion: 5000 });

// Notificaciones y eventos
const notificationService = new NotificationService([new ConsoleNotifier(), new MemoryNotifier()]);
const observer = new InvoiceObserver({ notificationService });

// Casos de uso
const invoiceService = new InvoiceService({ transactionManager, customers, tracks, invoices });
const invoiceMutations = new InvoiceMutationService({ transactionManager, invoices, payments });
const invoicePayments = new InvoicePaymentService({ transactionManager, invoices, payments, paymentGateway: circuitBreaker });
const invoiceProxy = new InvoiceProxy({ invoiceService, invoiceMutations, invoicePayments, events: observer });
const acidVerification = new AcidVerificationService({
  transactionManager, customers, tracks, invoices, payments, invoiceService, invoiceMutations, invoicePayments,
});

// Controladores HTTP
const customerController = createCustomerController({ customers });
const trackController = createTrackController({ tracks });
const invoiceController = createInvoiceController({ invoices, invoiceProxy });
const paymentController = createPaymentController({ circuitBreaker, providerAdmin });
const auditController = createAuditController({ observer });
const architectureController = createArchitectureController({
  components: {
    invoiceProxy, invoiceService, invoiceMutations, invoicePayments,
    invoices, payments, customers, tracks, transactionManager,
    circuitBreaker, paymentAdapter, notificationService, observer,
  },
  notificationService, observer,
});
const verificationController = createVerificationController({ acidVerification });

function createAuthService(env, oauthConfig = createOAuthConfig(env)) {
  return new AuthService({
    users: new UserRepository(pool), passwords, tokens: createAccessTokens(env),
    externalAuth0: new Auth0Service(oauthConfig.auth0), allowedSubjects: oauthConfig.allowedSubjects,
  });
}

module.exports = {
  customerController, trackController, invoiceController, paymentController,
  auditController, architectureController, verificationController, createAuthService,
};
