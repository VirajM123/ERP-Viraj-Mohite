import express from "express";
import mongoose from "mongoose";
import { writeAuditEvent } from "./audit.js";

export default function createSecuritySetupRouter(User) {

  const router = express.Router();

  /* =========================================================
     PERMISSION COLUMNS
  ========================================================= */

  const PERMISSION_COLUMNS = [
    {
      key: "view",
      label: "View",
    },
    {
      key: "add",
      label: "Add",
    },
    {
      key: "edit",
      label: "Edit",
    },
    {
      key: "delete",
      label: "Delete",
    },
    {
      key: "print",
      label: "Print",
    },
    {
      key: "export",
      label: "Export",
    },
  ];

  /* =========================================================
     DEFAULT OPERATION GROUPS
  ========================================================= */

  /*
  COPY YOUR COMPLETE DEFAULT_OPERATION_GROUPS
  FROM SecuritySetup.jsx HERE.
  
  DO NOT CHANGE ANYTHING.
  */

  const DEFAULT_OPERATION_GROUPS = [
    {
      id: "accounting", name: "Accounting", operations: [
        { id: "financial-period-view", name: "Financial period view", module: "ACCOUNTING", operation: "FINANCIAL_PERIOD_VIEW" },
        { id: "financial-period-configure", name: "Financial period configure", module: "ACCOUNTING", operation: "FINANCIAL_PERIOD_CONFIGURE" },
        { id: "financial-period-close", name: "Financial period close", module: "ACCOUNTING", operation: "FINANCIAL_PERIOD_CLOSE" },
        { id: "financial-period-reopen", name: "Financial period reopen", module: "ACCOUNTING", operation: "FINANCIAL_PERIOD_REOPEN" },
      ],
    },
    {
      id: "master",
      name: "Master",
      icon: "📁",
      operations: [
        {
          id: "master-company",
          name: "Company",
          module: "MASTER",
          operation: "COMPANY",
        },
        {
          id: "master-account",
          name: "Account",
          module: "MASTER",
          operation: "ACCOUNT",
        },
        {
          id: "master-product",
          name: "Product",
          module: "MASTER",
          operation: "PRODUCT",
        },
        { id: "master-service", name: "Service", module: "MASTER", operation: "SERVICE" },

        {
          id: "master-other-account",
          name: "Other Account",
          module: "MASTER",
          operation: "OTHER_ACCOUNT",
        },
        {
          id: "master-group",
          name: "Group",
          module: "MASTER",
          operation: "GROUP",
        },
        {
          id: "master-category",
          name: "Category",
          module: "MASTER",
          operation: "CATEGORY",
        },
        {
          id: "master-gst",
          name: "GST",
          module: "MASTER",
          operation: "GST",
        },
        {
          id: "master-salesman",
          name: "Salesman",
          module: "MASTER",
          operation: "SALESMAN",
        },
        {
          id: "master-area",
          name: "Area",
          module: "MASTER",
          operation: "AREA",
        },
        {
          id: "master-godown",
          name: "Godown",
          module: "MASTER",
          operation: "GODOWN",
        },
        {
          id: "master-customer-bank",
          name: "Customer Bank",
          module: "MASTER",
          operation: "CUSTOMER_BANK",
        },
      ],
    },
    {
      id: "mapping",
      name: "Mapping",
      icon: "📁",
      operations: [
        {
          id: "mapping-salesman-area",
          name: "Salesman To Area",
          module: "MAPPING",
          operation: "SALESMAN_TO_AREA",
        },
        {
          id: "mapping-area-party",
          name: "Area To Party",
          module: "MAPPING",
          operation: "AREA_TO_PARTY",
        },
        {
          id: "mapping-product",
          name: "Product Mapping",
          module: "MAPPING",
          operation: "PRODUCT_MAPPING",
        },
      ],
    },
    {
      id: "sales",
      name: "Sales",
      icon: "📊",
      operations: [
        {
          id: "sales-billing",
          name: "Sales Billing",
          module: "SALES",
          operation: "SALES_BILLING",
        },
        { id: "sales-service", name: "Sales Service", module: "SALES", operation: "SALES_SERVICE" },
        {
          id: "sales-rate-override",
          name: "Sales Rate Override",
          module: "SALES",
          operation: "SALES_RATE_OVERRIDE",
        },
        {
          id: "sales-quotation",
          name: "Quotation",
          module: "SALES",
          operation: "QUOTATION",
        },
        {
          id: "sales-load",
          name: "Create Load",
          module: "SALES",
          operation: "CREATE_LOAD",
        },
        {
          id: "sales-settle-load",
          name: "Settle Load",
          module: "SALES",
          operation: "SETTLE_LOAD",
        },
      ],
    },
    {
      id: "vouchers",
      name: "Vouchers",
      icon: "📁",
      operations: [
        {
          id: "voucher-purchase",
          name: "Purchase",
          module: "VOUCHERS",
          operation: "PURCHASE",
        },
        { id: "voucher-purchase-order-view", name: "Purchase Order - View", module: "VOUCHERS", operation: "PURCHASE_ORDER_VIEW" },
        { id: "voucher-purchase-order-add", name: "Purchase Order - Add", module: "VOUCHERS", operation: "PURCHASE_ORDER_ADD" },
        { id: "voucher-purchase-order-edit", name: "Purchase Order - Edit", module: "VOUCHERS", operation: "PURCHASE_ORDER_EDIT" },
        { id: "voucher-purchase-order-submit", name: "Purchase Order - Submit", module: "VOUCHERS", operation: "PURCHASE_ORDER_SUBMIT" },
        { id: "voucher-purchase-order-approve", name: "Purchase Order - Approve", module: "VOUCHERS", operation: "PURCHASE_ORDER_APPROVE" },
        { id: "voucher-purchase-order-reject", name: "Purchase Order - Reject", module: "VOUCHERS", operation: "PURCHASE_ORDER_REJECT" },
        { id: "voucher-purchase-order-convert", name: "Purchase Order - Convert to Purchase", module: "VOUCHERS", operation: "PURCHASE_ORDER_CONVERT" },
        { id: "voucher-purchase-order-cancel", name: "Purchase Order - Cancel", module: "VOUCHERS", operation: "PURCHASE_ORDER_CANCEL" },
        { id: "voucher-purchase-order-close", name: "Purchase Order - Close", module: "VOUCHERS", operation: "PURCHASE_ORDER_CLOSE" },
        { id: "voucher-purchase-order-print", name: "Purchase Order - Print", module: "VOUCHERS", operation: "PURCHASE_ORDER_PRINT" },
        { id: "voucher-purchase-order-export", name: "Purchase Order - Export", module: "VOUCHERS", operation: "PURCHASE_ORDER_EXPORT" },
        {
          id: "voucher-credit-note",
          name: "Credit Note",
          module: "VOUCHERS",
          operation: "CREDIT_NOTE",
        },
        {
          id: "voucher-debit-note",
          name: "Debit Note",
          module: "VOUCHERS",
          operation: "DEBIT_NOTE",
        },
        {
          id: "voucher-stock-adjustment",
          name: "Stock Adjustment",
          module: "VOUCHERS",
          operation: "STOCK_ADJUSTMENT",
        },

      ],
    },
    {
      id: "transactions",
      name: "Transactions",
      icon: "📁",
      operations: [
        {
          id: "transactions-receipt",
          name: "Receipt",
          module: "TRANSACTIONS",
          operation: "RECEIPT",
        },
        {
          id: "transaction-cheque-bounce",
          name: "Cheque Bounce",
          module: "TRANSACTIONS",
          operation: "CHEQUE_BOUNCE",
        },
        {
          id: "transaction-pdc",
          name: "PDC Docket",
          module: "TRANSACTIONS",
          operation: "PDC_DOCKET",
        },
        {
          id: "transaction-journal",
          name: "Journal Voucher",
          module: "TRANSACTIONS",
          operation: "JOURNAL_VOUCHER",
        },
        {
          id: "transaction-contra",
          name: "Contra",
          module: "TRANSACTIONS",
          operation: "CONTRA",
        },
        {
          id: "transactions-payment",
          name: "Payment",
          module: "TRANSACTIONS",
          operation: "PAYMENT",
        },


        {
          id: "transaction-collection",
          name: "Collection Voucher",
          module: "TRANSACTIONS",
          operation: "COLLECTION_VOUCHER",
        },
        {
          id: "transaction-bank-reconciliation",
          name: "Bank Reconciliation / Unreconciliation",
          module: "TRANSACTIONS",
          operation: "BANK_RECONCILIATION",
        },
        {
          id: "transaction-collection-reconciliation",
          name: "Collection Reconciliation",
          module: "TRANSACTIONS",
          operation: "COLLECTION_RECONCILIATION",
        },


      ],
    },
    {
      id: "reports",
      name: "Reports",
      icon: "📈",
      operations: [
        {
          id: "report-party-sales",
          name: "Party Wise Sales",
          module: "REPORTS",
          operation: "PARTY_WISE_SALES",
        },
        {
          id: "report-product-sales",
          name: "Product Wise Sales",
          module: "REPORTS",
          operation: "PRODUCT_WISE_SALES",
        },
        {
          id: "report-stock",
          name: "Stock Report",
          module: "REPORTS",
          operation: "STOCK_REPORT",
        },
        {
          id: "report-outstanding",
          name: "Outstanding Report",
          module: "REPORTS",
          operation: "OUTSTANDING_REPORT",
        },
        {
          id: "report-gst",
          name: "GST Reports",
          module: "REPORTS",
          operation: "GST_REPORTS",
        },
        {
          id: "report-purchase",
          name: "Purchase Reports",
          module: "REPORTS",
          operation: "PURCHASE_REPORT",
        },
        { id: "report-financial", name: "Financial Reports", module: "REPORTS", operation: "FINANCIAL_REPORT" },
        { id: "report-credit-control", name: "Credit Control", module: "REPORTS", operation: "CREDIT_CONTROL" },
        { id: "report-audit-trail", name: "Audit Trail", module: "REPORTS", operation: "AUDIT_TRAIL" },
        { id: "report-permission-audit", name: "Permission Audit", module: "REPORTS", operation: "PERMISSION_AUDIT" },
      ],
    },
    {
      id: "tools",
      name: "Tools",
      icon: "🛠",
      operations: [
        {
          id: "tools-general-setup-1",
          name: "General Setup 1",
          module: "TOOLS",
          operation: "GENERAL_SETUP_1",
        },
        {
          id: "tools-general-setup-2",
          name: "General Setup 2",
          module: "TOOLS",
          operation: "GENERAL_SETUP_2",
        },
        {
          id: "tools-security-setup",
          name: "Security Setup",
          module: "TOOLS",
          operation: "SECURITY_SETUP",
        },
        {
          id: "tools-data-export",
          name: "Data Export",
          module: "TOOLS",
          operation: "DATA_EXPORT",
        },
        { id: "tools-company-series", name: "Company Wise Series", module: "TOOLS", operation: "COMPANY_WISE_SERIES" },
        { id: "tools-batch-lock", name: "Batch Lock / Unlock", module: "TOOLS", operation: "BATCH_LOCK" },
        { id: "tools-batch-rate-override", name: "Batch Sales Rate Override", module: "TOOLS", operation: "BATCH_RATE_OVERRIDE" },
        { id: "tools-print-settings", name: "Print Settings", module: "TOOLS", operation: "PRINT_SETTINGS" },
        { id: "tools-desktop-import", name: "Desktop Backup Import", module: "TOOLS", operation: "DESKTOP_IMPORT" },
      ],
    },
    {
      id: "system",
      name: "System",
      icon: "⚙️",
      operations: [
        {
          id: "system-users",
          name: "Users",
          module: "SYSTEM",
          operation: "USERS",
        },
        {
          id: "system-firms",
          name: "Firms",
          module: "SYSTEM",
          operation: "FIRMS",
        },
        {
          id: "system-database",
          name: "Database",
          module: "SYSTEM",
          operation: "DATABASE",
        },
      ],
    },
  ];

  /* =========================================================
     HELPER FUNCTIONS
  ========================================================= */

  const createBlankPermission = () => ({
    view: false,
    add: false,
    edit: false,
    delete: false,
    print: false,
    export: false,
  });

  const createFullPermission = () => ({
    view: true,
    add: true,
    edit: true,
    delete: true,
    print: true,
    export: true,
  });

  const readString = (value, fallback = "") => {
    if (value === undefined || value === null) {
      return fallback;
    }

    return String(value).trim();
  };

  const normalizeRole = (role = "USER") =>
    String(role)
      .trim()
      .toUpperCase();

  const STANDARD_USER_ACCESS = {
    master: {
      COMPANY: ["view"], ACCOUNT: ["view"], PRODUCT: ["view"],
      GROUP: ["view"], CATEGORY: ["view"], GST: ["view"],
      GODOWN: ["view"],
    },
    sales: {
      SALES_BILLING: ["view", "add", "print"],
      QUOTATION: ["view", "add", "print"],
    },
    reports: { STOCK_REPORT: ["view"] },
  };

  /* =========================================================
     DEFAULT USER PERMISSIONS
  ========================================================= */

  const createDefaultPermissions = (
    role = "USER"
  ) => {
    const isAdmin =
      normalizeRole(role) ===
      "DISTRIBUTOR_ADMIN";

    const permissions = {};

    DEFAULT_OPERATION_GROUPS.forEach(
      (group) => {
        permissions[group.id] = {};

        group.operations.forEach(
          (operation) => {
            const standardAccess = STANDARD_USER_ACCESS[group.id]?.[operation.operation] || [];
            permissions[group.id][
              operation.operation
            ] = {
              view: isAdmin || standardAccess.includes("view"),
              add: isAdmin || standardAccess.includes("add"),
              edit: isAdmin || standardAccess.includes("edit"),
              delete: isAdmin || standardAccess.includes("delete"),
              print: isAdmin || standardAccess.includes("print"),
              export: isAdmin || standardAccess.includes("export"),
            };
          }
        );
      }
    );

    return permissions;
  };
  /* =========================================================
     SECURITY SETUP SCHEMA
  ========================================================= */

  const securitySetupSchema = new mongoose.Schema(
    {
      distributorId: {
        type: String,
        required: true,
        trim: true,
      },

      firmId: {
        type: String,
        required: true,
        trim: true,
      },

      firmName: {
        type: String,
        default: "",
        trim: true,
      },

      userId: {
        type: String,
        required: true,
        trim: true,
      },

      userName: {
        type: String,
        required: true,
        trim: true,
      },

      role: {
        type: String,
        default: "USER",
        trim: true,
        uppercase: true,
      },

      permissions: {
        type: mongoose.Schema.Types.Mixed,
        default: {},
      },

      updatedBy: {
        type: String,
        default: "",
        trim: true,
      },

      isActive: {
        type: Boolean,
        default: true,
      },
    },
    {
      timestamps: true,
      collection: "Mas_SecuritySetup",
    }
  );

  /* =========================================================
     INDEX
  ========================================================= */

  securitySetupSchema.index(
    {
      distributorId: 1,
      firmId: 1,
      userId: 1,
    },
    {
      unique: true,
    }
  );

  /* =========================================================
     MODEL
  ========================================================= */

  const SecuritySetup =
    mongoose.models.Mas_SecuritySetup ||
    mongoose.model(
      "Mas_SecuritySetup",
      securitySetupSchema
    );



  /* =========================================================
     ROUTES WILL COME HERE
  ========================================================= */


  const knownPermission = (moduleCode, operationCode, action) =>
    PERMISSION_COLUMNS.some((column) => column.key === String(action).toLowerCase()) &&
    DEFAULT_OPERATION_GROUPS.some((group) => group.operations.some((operation) =>
      operation.module === String(moduleCode).toUpperCase() &&
      operation.operation === String(operationCode).toUpperCase()));

  const checkPermission = (
    permissions,
    moduleCode,
    operationCode,
    action
  ) => {
    if (!knownPermission(moduleCode, operationCode, action)) return false;

    const role = normalizeRole(
      permissions?.role
    );

    /*
     * Distributor Admin
     */
    if (role === "DISTRIBUTOR_ADMIN") {
      return true;
    }

    if (!permissions) {
      return false;
    }

    const modulePermissions =
      permissions[
      String(moduleCode).toLowerCase()
      ];

    if (!modulePermissions) {
      return false;
    }

    const operationPermissions =
      modulePermissions[
      String(operationCode).toUpperCase()
      ];

    if (!operationPermissions) {
      return false;
    }

    return Object.hasOwn(operationPermissions, String(action).toLowerCase()) &&
      operationPermissions[String(action).toLowerCase()] === true;
  };

  const authorizeOneOf = async (
    distributorId,
    firmId,
    userId,
    role,
    alternatives
  ) => {
    if (!distributorId || !firmId || !userId) return false;
    const known = alternatives.filter(permission => knownPermission(...permission));
    if (!known.length) return false;

    /*
     * Distributor Admin
     */
    if (
      normalizeRole(role) ===
      "DISTRIBUTOR_ADMIN"
    ) {
      return true;
    }

    const security =
      await SecuritySetup.findOne({
        distributorId,
        firmId,
        userId,
        isActive: true,
      }).lean();

    const effective = security ? { ...security.permissions, role } : createDefaultPermissions("USER");
    return known.some(permission => checkPermission(effective, ...permission));
  };
  const authorize = (distributorId, firmId, userId, role, moduleCode, operationCode, action) =>
    authorizeOneOf(distributorId, firmId, userId, role, [[moduleCode, operationCode, action]]);
  /* =========================================================
     AUTHORIZATION MIDDLEWARE
  ========================================================= */

  const authorizeRequest =
    (moduleCode, operationCode, action) =>
      async (req, res, next) => {
        try {

          const distributorId = readString(req.auth?.distributorId);
          const firmId = readString(req.auth?.firmId);
          const userId = readString(req.auth?.userId);
          const role = normalizeRole(req.auth?.role);

          req.security = {
            distributorId,
            firmId,
            userId,
            role,
          };

          if (
            !distributorId ||
            !firmId ||
            !userId
          ) {
            return res.status(401).json({
              success: false,
              message: "User session not found.",
            });
          }

          const allowed = await authorize(
            distributorId,
            firmId,
            userId,
            role,
            moduleCode,
            operationCode,
            action
          );

          if (!allowed) {
            return res.status(403).json({
              success: false,
              message: "You do not have permission.",
            });
          }

          next();
        } catch (error) {
          console.error("Authorization Error:", error);

          return res.status(500).json({
            success: false,
            message: "Authorization failed.",
          });
        }
      };
  /* =========================================================
     LOAD SECURITY SETUP
  ========================================================= */

  const requireDistributorAdmin = (req, res, next) => {
    if (normalizeRole(req.auth?.role) !== "DISTRIBUTOR_ADMIN") {
      return res.status(403).json({ success: false, message: "Distributor administrator permission is required." });
    }
    next();
  };

  router.get("/", requireDistributorAdmin, async (req, res) => {
    try {
      const distributorId = readString(req.auth?.distributorId);
      const firmId = readString(req.auth?.firmId);

      if (!distributorId || !firmId) {
        return res.status(400).json({
          success: false,
          message: "Distributor and Firm are required.",
        });
      }

      const users = await User.find({
        distributorId,
        firmId,
        isActive: true,
      })
        .select("-password -oldPassword")
        .sort({ userName: 1 })
        .lean();

      const resultUsers = [];

      for (const user of users) {
        let security = await SecuritySetup.findOne({
          distributorId,
          firmId,
          userId: user.userId,
        });

        if (!security) {
          security = await SecuritySetup.create({
            distributorId,
            firmId,
            firmName: user.firmName,
            userId: user.userId,
            userName: user.userName,
            role: normalizeRole(user.role),
            permissions: createDefaultPermissions(
              normalizeRole(user.role)
            ),
          });
        }

        resultUsers.push({
          ...user,
          permissions: security.permissions,
        });
      }

      return res.json({
        success: true,

        operationGroups: DEFAULT_OPERATION_GROUPS,

        users: resultUsers,
      });

    } catch (error) {

      console.error(error);

      return res.status(500).json({
        success: false,
        message: "Unable to load security setup.",
      });

    }
  });

  router.get("/my-permissions", async (req, res) => {
    try {
      const distributorId = readString(req.auth?.distributorId);
      const firmId = readString(req.auth?.firmId);
      const userId = readString(req.auth?.userId);
      const role = normalizeRole(req.auth?.role);

      if (!distributorId || !firmId || !userId) {
        return res.status(400).json({
          success: false,
          message:
            "distributorId, firmId and userId are required.",
        });
      }

      /*
       * Distributor Admin
       * No need to read Security Setup.
       */
      if (role === "DISTRIBUTOR_ADMIN") {
        return res.json({
          success: true,
          isAdministrator: true,
          permissions: createDefaultPermissions("DISTRIBUTOR_ADMIN"),
        });
      }

      /*
       * Normal User
       */
      const security =
        await SecuritySetup.findOne({
          distributorId,
          firmId,
          userId,
          isActive: true,
        }).lean();

      if (!security) {
        return res.json({
          success: true,
          isAdministrator: false,
          permissions: createDefaultPermissions("USER"),
        });
      }

      return res.json({
        success: true,
        isAdministrator: false,
        permissions: security.permissions || {},
      });
    } catch (error) {
      console.error(
        "My Permission Error:",
        error
      );

      return res.status(500).json({
        success: false,
        message:
          "Unable to load user permissions.",
      });
    }
  });
  /* =========================================================
     SAVE SECURITY SETUP
  ========================================================= */

  router.put("/", requireDistributorAdmin, async (req, res) => {
    let session;
    try {
      const distributorId = readString(req.auth?.distributorId);
      const firmId = readString(req.auth?.firmId);
      const updatedBy = readString(req.auth?.userId);

      if (!Array.isArray(req.body.users)) {
        return res.status(400).json({ success: false, message: "Users must be an array." });
      }
      const users = req.body.users;

      if (!distributorId || !firmId) {
        return res.status(400).json({
          success: false,
          message: "Distributor and Firm are required.",
        });
      }

      for (const user of users) {
        if (!user || typeof user.userId !== "string" || !user.userId.trim() ||
            !user.permissions || typeof user.permissions !== "object" || Array.isArray(user.permissions)) {
          return res.status(400).json({ success: false, message: "Invalid user permissions." });
        }
        for (const [moduleCode, operations] of Object.entries(user.permissions)) {
          if (!DEFAULT_OPERATION_GROUPS.some((group) => group.id === moduleCode) ||
              !operations || typeof operations !== "object" || Array.isArray(operations)) {
            return res.status(400).json({ success: false, message: "Invalid permission module." });
          }
          for (const [operationCode, actions] of Object.entries(operations)) {
            if (!knownPermission(moduleCode, operationCode, "view") ||
                !actions || typeof actions !== "object" || Array.isArray(actions) ||
                Object.entries(actions).some(([action, value]) =>
                  !knownPermission(moduleCode, operationCode, action) || typeof value !== "boolean")) {
              return res.status(400).json({ success: false, message: "Invalid permission operation or action." });
            }
          }
        }
      }

      session = await mongoose.startSession();
      await session.withTransaction(async () => {
      for (const user of users) {
        const target = await User.findOne({ distributorId, firmId, userId: user.userId, isActive: true }).session(session).lean();
        if (!target) {
          const error = new Error("User does not belong to this firm or is inactive.");
          error.status = 400;
          throw error;
        }
        const before = await SecuritySetup.findOne({ distributorId, firmId, userId: user.userId }).session(session).lean();
        await SecuritySetup.findOneAndUpdate(
          {
            distributorId,
            firmId,
            userId: user.userId,
          },
          {
            $set: {
              permissions: user.permissions,
              updatedBy,
              isActive: true,
              userName: target.userName,
              role: normalizeRole(target.role),
              firmName: target.firmName,
            },
          },
          {
            new: true,
            upsert: true,
            session,
            runValidators: true,
          }
        );
        await writeAuditEvent(req, {
          entityType: "SECURITY_SETUP", entityId: user.userId, action: "UPDATE",
          before: before?.permissions, after: user.permissions,
        }, session);
      }
      });

      return res.json({
        success: true,
        message: "Security permissions saved successfully.",
      });

    } catch (error) {

      console.error(error);

      return res.status(error.status === 400 ? 400 : 500).json({
        success: false,
        message: error.status === 400 ? error.message : "Unable to save security permissions.",
      });

    } finally {
      if (session) await session.endSession();
    }
  });
  router.authorizeRequest =
    authorizeRequest;

  router.authorize =
    authorize;
  router.authorizeOneOf = authorizeOneOf;

  router.checkPermission =
    checkPermission;
  return router;
}
