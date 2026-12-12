const User = require("./user.model");
const Role = require("./role.model");
const Route = require("./route.model");
const UserPermission = require("./userPermission.model");
const Courier = require("./courier.model");
const CourierCompany = require("./courierCompany.model");
const CourierCharge = require("./courierCharge.model");
const CourierAttempt = require("./courierAttempt.model");
const Product = require("./product.model");
const ProductImage = require("./productImage.model");
const ProductMedia = require("./productMedia.model");
const Stock = require("./stock.model");
const StockMovement = require("./stockMovement.model");
const Customer = require("./customer.model");
const Sale = require("./sells.model");
const SaleItem = require("./sellsItem.model");
const Notification = require("./notification.model");
const SerialUnit = require("./serialUnit.model");
const Dealer = require("./dealer.model");
const Payment = require("./payment.model");
const AccountEntry = require("./accountEntry.model");
const DailyAccountBalance = require("./dailyBalance.model");
const BankAccount = require("./bankAccount.model");
const SaleBankAccount = require("./saleBankAccount.model");
const CustomerLedgerEntry = require("./customerLedgerEntry.model");
const LedgerEntryBankAccount = require("./ledgerEntryBankAccount.model");
const PendingBill = require("./pendingBill.model");
const PendingBillPayment = require("./pendingBillPayment.model");
const Platform = require("./platform.model");
const Lead = require("./lead.model");
const Project = require("./project.model");
const ProjectMember = require("./projectMember.model");
const Task = require("./task.model");
const TaskAssignee = require("./taskAssignee.model");
const TaskStatusHistory = require("./taskStatusHistory.model");
const ActivityLog = require("./activityLog.model");
const TaskNote = require("./taskNote.model");
const AfterService = require("./afterService.model");
const AfterServiceFile = require("./afterServiceFile.model");
const SaleCancellationLog = require("./saleCancellationLog.model");
const SerialHistory = require("./serialHistory.model");
const Complaint = require("./complaint.model");
const ComplaintAssignee = require("./complaintAssignee.model");
const ComplaintLog = require("./complaintLog.model");
const PersonalAuditLog = require("./personalAuditLog.model");

// Role associations
Role.hasMany(User, { foreignKey: "roleId" });
User.belongsTo(Role, { foreignKey: "roleId" });

// Per-user permissions (Settings → Route Setting) — the sole source of route-level access
// for non-Admin users. Absence of a row means no access — see authorize.js and
// permission.controller.js.
User.hasMany(UserPermission, { foreignKey: "userId" });
UserPermission.belongsTo(User, { foreignKey: "userId" });

Route.hasMany(UserPermission, { foreignKey: "routeId" });
UserPermission.belongsTo(Route, { foreignKey: "routeId" });

// Courier associations
User.hasMany(Courier, { foreignKey: "userId" });
Courier.belongsTo(User, { foreignKey: "userId" });

// Self-referencing link from an Incoming courier row to the Outgoing courier row auto-created
// for it when marked Done (see courier.controller.js#completeIncomingCourier).
Courier.belongsTo(Courier, { foreignKey: "linkedCourierId", as: "linkedCourier" });
// Earlier, failed delivery attempts (charge / tracking kept per attempt).
Courier.hasMany(CourierAttempt, { foreignKey: "courierId", as: "attempts", onDelete: "CASCADE" });
CourierAttempt.belongsTo(Courier, { foreignKey: "courierId" });

// Customer associations
Customer.hasMany(Sale, { foreignKey: "customerId", as: "sales" });
Sale.belongsTo(Customer, { foreignKey: "customerId", as: "customer" });

User.hasMany(Customer, { foreignKey: "createdBy" });
Customer.belongsTo(User, { foreignKey: "createdBy", as: "creator" });

// Product ↔ Stock (one-to-one: each product has one stock record)
Product.hasOne(Stock, { foreignKey: "productId" });
Stock.belongsTo(Product, { foreignKey: "productId" });

// Product ↔ ProductImage (one-to-many: up to 4 photos stored in the DB, lowest sortOrder = cover)
Product.hasMany(ProductImage, { foreignKey: "productId", as: "images", onDelete: "CASCADE" });
ProductImage.belongsTo(Product, { foreignKey: "productId" });

// Product ↔ ProductMedia (images embedded in the rich description; productId stays null until a
// description that uses the image is saved — see productMedia.model.js)
Product.hasMany(ProductMedia, { foreignKey: "productId", as: "descriptionMedia", onDelete: "CASCADE" });
ProductMedia.belongsTo(Product, { foreignKey: "productId" });

// Product ↔ StockMovement (one-to-many: audit trail)
Product.hasMany(StockMovement, { foreignKey: "productId" });
StockMovement.belongsTo(Product, { foreignKey: "productId" });

// User ↔ StockMovement (who made the adjustment)
User.hasMany(StockMovement, { foreignKey: "createdBy" });
StockMovement.belongsTo(User, { foreignKey: "createdBy", as: "creator" });

// Product ↔ SaleItem
Product.hasMany(SaleItem, { foreignKey: "productId" });
SaleItem.belongsTo(Product, { foreignKey: "productId" });

// Sale ↔ SaleItem (one-to-many)
Sale.hasMany(SaleItem, { foreignKey: "saleId", as: "items" });
SaleItem.belongsTo(Sale, { foreignKey: "saleId" });

// User ↔ Sale (who created the sale)
User.hasMany(Sale, { foreignKey: "createdBy" });
Sale.belongsTo(User, { foreignKey: "createdBy", as: "creator" });

// Product ↔ SerialUnit (one-to-many: individual tracked units of a SERIALIZED product)
Product.hasMany(SerialUnit, { foreignKey: "productId" });
SerialUnit.belongsTo(Product, { foreignKey: "productId" });

// Dealer ↔ Stock/StockMovement/SerialUnit (who we bought inventory from)
Dealer.hasMany(Stock, { foreignKey: "dealerId" });
Stock.belongsTo(Dealer, { foreignKey: "dealerId" });

Dealer.hasMany(StockMovement, { foreignKey: "dealerId" });
StockMovement.belongsTo(Dealer, { foreignKey: "dealerId" });

Dealer.hasMany(SerialUnit, { foreignKey: "dealerId" });
SerialUnit.belongsTo(Dealer, { foreignKey: "dealerId" });

// SaleItem ↔ SerialUnit (which specific units were reserved/sold for this order line)
SaleItem.hasMany(SerialUnit, { foreignKey: "saleItemId" });
SerialUnit.belongsTo(SaleItem, { foreignKey: "saleItemId" });

// Sale/SaleItem ↔ Courier (courier record auto-created on physical fulfillment)
Sale.hasMany(Courier, { foreignKey: "saleId" });
Courier.belongsTo(Sale, { foreignKey: "saleId" });
SaleItem.hasMany(Courier, { foreignKey: "saleItemId" });
Courier.belongsTo(SaleItem, { foreignKey: "saleItemId" });

// Sale ↔ Payment (itemized payment history)
Sale.hasMany(Payment, { foreignKey: "saleId", as: "payments" });
Payment.belongsTo(Sale, { foreignKey: "saleId" });
User.hasMany(Payment, { foreignKey: "createdBy" });
Payment.belongsTo(User, { foreignKey: "createdBy", as: "creator" });

// User ↔ Notification (personal, per-user notifications)
User.hasMany(Notification, { foreignKey: "recipientUserId" });
Notification.belongsTo(User, { foreignKey: "recipientUserId", as: "recipient" });

// Courier ↔ AccountEntry (the Accounts/Expense entry auto-created when an Incoming courier is
// marked Done) + User ↔ AccountEntry (who triggered it)
Courier.hasOne(AccountEntry, { foreignKey: "courierId" });
AccountEntry.belongsTo(Courier, { foreignKey: "courierId" });
User.hasMany(AccountEntry, { foreignKey: "createdBy" });
AccountEntry.belongsTo(User, { foreignKey: "createdBy", as: "creator" });
// Who moved an entry to Personal (see accountEntry.model.js#isPersonal).
AccountEntry.belongsTo(User, { foreignKey: "personalMarkedBy", as: "personalMarker" });
PersonalAuditLog.belongsTo(User, { foreignKey: "userId", as: "user" });

// Customer ↔ AccountEntry (Income entries may optionally reference a real customer)
Customer.hasMany(AccountEntry, { foreignKey: "customerId" });
AccountEntry.belongsTo(Customer, { foreignKey: "customerId", as: "customer" });

// BankAccount ↔ AccountEntry (which configured bank account an Income/Expense BankTransfer/UPI
// entry used — the "Select Bank" field, same pattern as Sale/Payment below).
BankAccount.hasMany(AccountEntry, { foreignKey: "bankAccountId" });
AccountEntry.belongsTo(BankAccount, { foreignKey: "bankAccountId", as: "bankAccount" });

// BankAccount ↔ Sale/Payment (which configured bank account a BankTransfer sale/payment used)
BankAccount.hasMany(Sale, { foreignKey: "bankAccountId" });
Sale.belongsTo(BankAccount, { foreignKey: "bankAccountId", as: "bankAccount" });
BankAccount.hasMany(Payment, { foreignKey: "bankAccountId" });
Payment.belongsTo(BankAccount, { foreignKey: "bankAccountId", as: "bankAccount" });

// Sale ↔ BankAccount payment allocation: the Sale form's paid amount can be split across
// multiple bank accounts, each row carrying its own amount (see saleBankAccount.model.js) — a
// plain many-to-many would lose the amount, so this is a hasMany/belongsTo through the join
// model directly rather than Sequelize's belongsToMany.
Sale.hasMany(SaleBankAccount, { foreignKey: "saleId", as: "bankPayments", onDelete: "CASCADE" });
SaleBankAccount.belongsTo(Sale, { foreignKey: "saleId" });
SaleBankAccount.belongsTo(BankAccount, { foreignKey: "bankAccountId", as: "bankAccount" });
BankAccount.hasMany(SaleBankAccount, { foreignKey: "bankAccountId" });

// Customer ↔ CustomerLedgerEntry (the running account ledger) + Sale (traceability only, not
// used for balance calc) + User (createdBy) + BankAccount (BankTransfer entries)
Customer.hasMany(CustomerLedgerEntry, { foreignKey: "customerId", as: "ledgerEntries" });
CustomerLedgerEntry.belongsTo(Customer, { foreignKey: "customerId", as: "customer" });
Sale.hasMany(CustomerLedgerEntry, { foreignKey: "saleId", as: "ledgerEntries" });
CustomerLedgerEntry.belongsTo(Sale, { foreignKey: "saleId", as: "sale" });
User.hasMany(CustomerLedgerEntry, { foreignKey: "createdBy" });
CustomerLedgerEntry.belongsTo(User, { foreignKey: "createdBy", as: "creator" });
BankAccount.hasMany(CustomerLedgerEntry, { foreignKey: "bankAccountId" });
CustomerLedgerEntry.belongsTo(BankAccount, { foreignKey: "bankAccountId", as: "bankAccount" });

// CustomerLedgerEntry ↔ BankAccount payment allocation: a ledger payment's amount can be split
// across multiple bank accounts, each row carrying its own amount (see
// ledgerEntryBankAccount.model.js) — same pattern as Sale ↔ SaleBankAccount above.
CustomerLedgerEntry.hasMany(LedgerEntryBankAccount, { foreignKey: "ledgerEntryId", as: "bankPayments", onDelete: "CASCADE" });
LedgerEntryBankAccount.belongsTo(CustomerLedgerEntry, { foreignKey: "ledgerEntryId" });
LedgerEntryBankAccount.belongsTo(BankAccount, { foreignKey: "bankAccountId", as: "bankAccount" });
BankAccount.hasMany(LedgerEntryBankAccount, { foreignKey: "bankAccountId" });

// Pending Bill ↔ User (who created it, who it became fully-paid/approved under) + Product/Dealer/
// StockMovement (restock-type bills only — see pendingBill.model.js#billType) + PendingBillPayment
// (one-to-many payment history, each independently verified — see pendingBill.controller.js)
User.hasMany(PendingBill, { foreignKey: "createdBy" });
PendingBill.belongsTo(User, { foreignKey: "createdBy", as: "creator" });
PendingBill.belongsTo(User, { foreignKey: "approvedBy", as: "approver" });

Product.hasMany(PendingBill, { foreignKey: "productId" });
PendingBill.belongsTo(Product, { foreignKey: "productId" });

Dealer.hasMany(PendingBill, { foreignKey: "dealerId" });
PendingBill.belongsTo(Dealer, { foreignKey: "dealerId", as: "dealer" });

StockMovement.hasOne(PendingBill, { foreignKey: "stockMovementId" });
PendingBill.belongsTo(StockMovement, { foreignKey: "stockMovementId", as: "stockMovement" });

PendingBill.hasMany(PendingBillPayment, { foreignKey: "pendingBillId", as: "payments" });
PendingBillPayment.belongsTo(PendingBill, { foreignKey: "pendingBillId" });

User.hasMany(PendingBillPayment, { foreignKey: "createdBy" });
PendingBillPayment.belongsTo(User, { foreignKey: "createdBy", as: "creator" });
User.hasMany(PendingBillPayment, { foreignKey: "verifiedBy" });
PendingBillPayment.belongsTo(User, { foreignKey: "verifiedBy", as: "verifier" });

// BankAccount ↔ PendingBillPayment (which configured bank account a BankTransfer/UPI payment
// used — the "Select Bank" field, same pattern as Sale/Payment above).
BankAccount.hasMany(PendingBillPayment, { foreignKey: "bankAccountId" });
PendingBillPayment.belongsTo(BankAccount, { foreignKey: "bankAccountId", as: "bankAccount" });

// Lead ↔ User (the owning Sales Employee who created it + the Admin who approved/rejected it) +
// Platform (lead source) + Product (what they're interested in) — see lead.model.js.
User.hasMany(Lead, { foreignKey: "createdBy" });
Lead.belongsTo(User, { foreignKey: "createdBy", as: "salesEmployee" });
Lead.belongsTo(User, { foreignKey: "approvedBy", as: "approver" });

Platform.hasMany(Lead, { foreignKey: "platformId" });
Lead.belongsTo(Platform, { foreignKey: "platformId", as: "platform" });

Product.hasMany(Lead, { foreignKey: "productId" });
Lead.belongsTo(Product, { foreignKey: "productId", as: "product" });

// Lead ↔ Sale: the Sell auto-created when a Lead's status is set to Complete (see
// lead.controller.js#ensureSaleForLead) — at most one per Lead, enforced by the unique index on
// Sale.leadId.
Lead.hasOne(Sale, { foreignKey: "leadId", as: "sale" });
Sale.belongsTo(Lead, { foreignKey: "leadId", as: "lead" });

// Task Management System — Project ↔ User (creator) + ProjectMember (who's on the project,
// soft-removable — see projectMember.model.js) + Task (the project's tasks, when
// taskType=PROJECT_TASK — see task.model.js#projectId).
User.hasMany(Project, { foreignKey: "createdBy" });
Project.belongsTo(User, { foreignKey: "createdBy", as: "creator" });

Project.hasMany(ProjectMember, { foreignKey: "projectId", as: "members" });
ProjectMember.belongsTo(Project, { foreignKey: "projectId" });
User.hasMany(ProjectMember, { foreignKey: "userId" });
ProjectMember.belongsTo(User, { foreignKey: "userId", as: "user" });
ProjectMember.belongsTo(User, { foreignKey: "addedBy", as: "addedByUser" });
ProjectMember.belongsTo(User, { foreignKey: "removedBy", as: "removedByUser" });

Project.hasMany(Task, { foreignKey: "projectId", as: "tasks" });
Task.belongsTo(Project, { foreignKey: "projectId", as: "project" });

// Task ↔ User: creator + the user who marked it Completed (cleared again on reopen — see
// task.controller.js#updateTaskStatus).
User.hasMany(Task, { foreignKey: "createdBy" });
Task.belongsTo(User, { foreignKey: "createdBy", as: "creator" });
Task.belongsTo(User, { foreignKey: "completedBy", as: "completer" });

// Task ↔ TaskAssignee (one-to-many, soft-removable — see taskAssignee.model.js).
Task.hasMany(TaskAssignee, { foreignKey: "taskId", as: "assignees" });
TaskAssignee.belongsTo(Task, { foreignKey: "taskId" });
User.hasMany(TaskAssignee, { foreignKey: "userId" });
TaskAssignee.belongsTo(User, { foreignKey: "userId", as: "user" });
TaskAssignee.belongsTo(User, { foreignKey: "assignedBy", as: "assignedByUser" });
TaskAssignee.belongsTo(User, { foreignKey: "removedBy", as: "removedByUser" });

// Task ↔ TaskStatusHistory (append-only status transition log — see taskStatusHistory.model.js).
Task.hasMany(TaskStatusHistory, { foreignKey: "taskId", as: "statusHistory" });
TaskStatusHistory.belongsTo(Task, { foreignKey: "taskId" });
TaskStatusHistory.belongsTo(User, { foreignKey: "changedBy", as: "changedByUser" });

// Task ↔ TaskNote (one-to-many, see taskNote.model.js).
Task.hasMany(TaskNote, { foreignKey: "taskId", as: "notes" });
TaskNote.belongsTo(Task, { foreignKey: "taskId" });
TaskNote.belongsTo(User, { foreignKey: "createdBy", as: "author" });

// ActivityLog is polymorphic (entityType/entityId — see activityLog.model.js) so it has no
// direct FK association to Task/Project; it's queried by entityType+entityId instead. Only
// the actor relation is a real FK.
User.hasMany(ActivityLog, { foreignKey: "actorId" });
ActivityLog.belongsTo(User, { foreignKey: "actorId", as: "actor" });
ActivityLog.belongsTo(User, { foreignKey: "subjectUserId", as: "subject" });

// Complaints — logged by one employee (creator), allocated to one or more (ComplaintAssignee), optionally
// linked to a Customer/Product; closed (final sign-off) by an Admin. See complaint.model.js.
User.hasMany(Complaint, { foreignKey: "createdBy" });
Complaint.belongsTo(User, { foreignKey: "createdBy", as: "creator" });
Complaint.hasMany(ComplaintAssignee, { foreignKey: "complaintId", as: "assigneeLinks", onDelete: "CASCADE" });
ComplaintAssignee.belongsTo(Complaint, { foreignKey: "complaintId" });
ComplaintAssignee.belongsTo(User, { foreignKey: "userId", as: "user" });
User.hasMany(ComplaintAssignee, { foreignKey: "userId" });
Complaint.belongsTo(User, { foreignKey: "closedBy", as: "closer" });
Customer.hasMany(Complaint, { foreignKey: "customerId" });
Complaint.belongsTo(Customer, { foreignKey: "customerId", as: "customer" });
Product.hasMany(Complaint, { foreignKey: "productId" });
Complaint.belongsTo(Product, { foreignKey: "productId", as: "product" });
// Work logs (updates / notes / issues for Admin) — see complaintLog.model.js.
Complaint.hasMany(ComplaintLog, { foreignKey: "complaintId", as: "logs", onDelete: "CASCADE" });
ComplaintLog.belongsTo(Complaint, { foreignKey: "complaintId" });
ComplaintLog.belongsTo(User, { foreignKey: "createdBy", as: "author" });
ComplaintLog.belongsTo(User, { foreignKey: "resolvedBy", as: "resolver" });

// After Services — reusable WhatsApp messages with files (see afterService.model.js).
User.hasMany(AfterService, { foreignKey: "createdBy" });
AfterService.belongsTo(User, { foreignKey: "createdBy", as: "creator" });
AfterService.hasMany(AfterServiceFile, { foreignKey: "afterServiceId", as: "files", onDelete: "CASCADE" });
AfterServiceFile.belongsTo(AfterService, { foreignKey: "afterServiceId" });

// Sale cancellation tracking — who cancelled (Sale.cancelledBy) plus the full audit trail
// (see order.service.js#cancelOrder).
User.hasMany(Sale, { foreignKey: "cancelledBy", as: "cancelledSales" });
Sale.belongsTo(User, { foreignKey: "cancelledBy", as: "canceller" });
Sale.hasMany(SaleCancellationLog, { foreignKey: "saleId", as: "cancellationLogs" });
SaleCancellationLog.belongsTo(Sale, { foreignKey: "saleId" });
SaleCancellationLog.belongsTo(User, { foreignKey: "cancelledBy", as: "canceller" });

// Serial audit trail (see serialHistory.model.js). saleId/userId are plain columns so the history
// survives later changes to the sale or user.
SerialUnit.hasMany(SerialHistory, { foreignKey: "serialId", as: "history", constraints: false });
SerialHistory.belongsTo(SerialUnit, { foreignKey: "serialId", constraints: false });
SerialHistory.belongsTo(User, { foreignKey: "userId", as: "user", constraints: false });

module.exports = {
  User,
  Role,
  Route,
  UserPermission,
  Courier,
  CourierCompany,
  CourierAttempt,
  CourierCharge,
  Customer,
  Product,
  ProductImage,
  ProductMedia,
  Stock,
  StockMovement,
  Sale,
  SaleItem,
  Notification,
  SerialUnit,
  Dealer,
  Payment,
  AccountEntry,
  DailyAccountBalance,
  BankAccount,
  SaleBankAccount,
  CustomerLedgerEntry,
  LedgerEntryBankAccount,
  PendingBill,
  PendingBillPayment,
  Platform,
  Lead,
  Project,
  ProjectMember,
  Task,
  TaskAssignee,
  TaskStatusHistory,
  ActivityLog,
  TaskNote,
  AfterService,
  AfterServiceFile,
  SaleCancellationLog,
  SerialHistory,
  Complaint,
  ComplaintAssignee,
  ComplaintLog,
  PersonalAuditLog,
};