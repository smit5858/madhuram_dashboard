const { getSummary, getStatement } = require("../services/bankStatement.service");
const { exportAccountEntries, formatDate } = require("../services/accountExport.service");

const errorResponse = (res, err) => res.status(err.statusCode || 500).json({ success: false, message: err.message });

// ₹-free Indian grouping (1,00,000.00): PDFKit's built-in Helvetica has no ₹ glyph, so the
// export headers say "(INR)" instead.
const formatINR = (value) =>
  Number(value || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// Excel: the same Indian grouping as a number format, so cells stay numeric.
const INR_NUM_FMT = "[>=10000000]##\\,##\\,##\\,##0.00;[>=100000]##\\,##\\,##0.00;##,##0.00";

const amountColumn = (key, header, value, pdfWidth = 85) => ({
  key,
  header,
  width: 16,
  pdfWidth,
  isAmount: true,
  numFmt: INR_NUM_FMT,
  format: formatINR,
  value,
  get: (r) => formatINR(value(r)),
});

const describePeriod = ({ from, to }) => `Period: ${formatDate(from)} to ${formatDate(to)}`;
const exportFormat = (query) => (query.format === "pdf" ? "pdf" : "excel");

// GET /bank-statement/summary?from=&to=
exports.getSummary = async (req, res) => {
  try {
    const data = await getSummary(req.query);
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// GET /bank-statement/summary/export?format=pdf|excel&from=&to=
exports.exportSummary = async (req, res) => {
  try {
    const summary = await getSummary(req.query);
    const rows = [...summary.accounts, ...(summary.unassigned ? [summary.unassigned] : [])];

    return await exportAccountEntries(
      exportFormat(req.query),
      {
        title: "Bank Statement Summary",
        filePrefix: "bank-statement-summary",
        filtersText: `${describePeriod(summary.range)} | Approved income only${
          summary.pending.entries ? ` (${summary.pending.entries} pending entries, INR ${formatINR(summary.pending.total)}, not included)` : ""
        }`,
        columns: [
          { key: "account", header: "Account", width: 30, pdfWidth: 250, get: (r) => r.label },
          amountColumn("openingBalance", "Opening Balance (INR)", (r) => r.openingBalance, 125),
          amountColumn("received", "Received (INR)", (r) => r.received, 125),
          amountColumn("currentBalance", "Current Balance (INR)", (r) => r.currentBalance, 125),
          { key: "entries", header: "Entries", width: 10, pdfWidth: 70, align: "right", get: (r) => String(r.entries) },
        ],
        leadingRows: [{ label: "Total (all banks + cash)", values: summary.total }],
        rows,
        showTotal: false,
      },
      res
    );
  } catch (err) {
    return errorResponse(res, err);
  }
};

// GET /bank-statement/:accountId?from=&to=&search=&page=&limit=  (accountId: bank id | cash | unassigned | all)
exports.getStatement = async (req, res) => {
  try {
    const { rows, meta, ...statement } = await getStatement(req.params.accountId, req.query);
    return res.status(200).json({ success: true, data: { ...statement, rows }, meta });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// GET /bank-statement/:accountId/export?format=pdf|excel&from=&to=&search=
// Bank-statement layout: opening balance row, every matching entry with its running balance,
// then the closing balance. Unassigned isn't a bank, so it's exported only as part of "All Accounts".
exports.exportStatement = async (req, res) => {
  try {
    if (String(req.params.accountId).toLowerCase() === "unassigned") {
      return res.status(400).json({ success: false, message: "Unassigned entries are exported as part of the All Accounts statement" });
    }

    const statement = await getStatement(req.params.accountId, req.query, { paginate: false });
    const isAll = statement.account.accountType === "ALL";
    const search = req.query.search && String(req.query.search).trim();

    const columns = [
      { key: "date", header: "Date", width: 12, pdfWidth: 58, get: (r) => formatDate(r.date) },
      { key: "receiptNo", header: "Receipt No.", width: 13, pdfWidth: 58, get: (r) => r.receiptNo || "" },
      { key: "reference", header: "Reference", width: 18, pdfWidth: 80, get: (r) => r.reference || "" },
      { key: "customer", header: "Customer / Party", width: 24, pdfWidth: 120, get: (r) => r.customerName || "" },
      {
        key: "description",
        header: "Description",
        width: 36,
        pdfWidth: isAll ? 186 : 266,
        get: (r) => [r.category, r.method, r.productName].filter(Boolean).join(" · "),
      },
      ...(isAll
        ? [{ key: "account", header: "Account", width: 18, pdfWidth: 80, get: (r) => statement.accountLabels?.[r.accountId] || r.accountId }]
        : []),
      amountColumn("amount", "Credit (INR)", (r) => r.amount, 90),
      amountColumn("runningBalance", "Balance (INR)", (r) => r.runningBalance, 90),
    ];

    return await exportAccountEntries(
      exportFormat(req.query),
      {
        title: "Bank Statement",
        filePrefix: `bank-statement-${statement.account.accountId}`,
        filtersText: [
          `Account: ${statement.account.label}`,
          describePeriod(statement.range),
          search ? `Search: "${search}"` : null,
        ]
          .filter(Boolean)
          .join(" | "),
        columns,
        leadingRows: [{ label: "Opening Balance", values: { runningBalance: statement.openingBalance } }],
        trailingRows: [
          {
            label: search ? `Total credits (${statement.rows.length} matching entries)` : `Total credits (${statement.rows.length} entries)`,
            values: { amount: statement.rows.reduce((sum, r) => sum + r.amount, 0) },
          },
          { label: "Closing Balance", values: { runningBalance: statement.closingBalance } },
        ],
        rows: statement.rows,
        showTotal: false,
      },
      res
    );
  } catch (err) {
    return errorResponse(res, err);
  }
};
