// The permission keys the app knows about.
//
// Kept apart from the hook so that adding one is a data change in a plain
// module, and so the admin grid can list them without importing React state.

/** The permission keys the app knows about, with a readable label for the admin screen. */
export const PERMISSION_REGISTRY: Array<{ key: string; label: string; description: string }> = [
  { key: 'customers.create', label: 'Create customers', description: 'Add a new customer to an agency' },
  { key: 'customers.edit', label: 'Edit customers', description: 'Change a customer\'s details' },
  { key: 'customers.delete', label: 'Delete customers', description: 'Remove a customer entirely' },
  { key: 'sales_orders.create', label: 'Create sales orders', description: 'Take an order from a customer' },
  { key: 'sales_orders.cancel', label: 'Cancel sales orders', description: 'Cancel an order raised today' },
  { key: 'invoices.create', label: 'Create invoices', description: 'Raise a bill' },
  { key: 'invoices.cancel', label: 'Cancel invoices', description: 'Cancel a bill raised today' },
  { key: 'collections.create', label: 'Record collections', description: 'Take a payment against invoices' },
  { key: 'returns.create', label: 'Take returns', description: 'Accept goods back from a customer' },
  { key: 'stock.adjust', label: 'Adjust stock', description: 'Change inventory counts' },
  { key: 'activity_log.delete_entry', label: 'Delete activity log entries', description: 'Permanently remove an entry from the daily log' },
  { key: 'targets.set', label: 'Set targets', description: 'Create and change sales targets for an agency' },
  { key: 'no_pay_day.mark', label: 'Mark a no-pay day', description: 'Decide that a day does not count as worked' },
  { key: 'reports.expense_audit', label: 'Review expense claims', description: "See every rep's food and fuel claims against the work they logged" },
  { key: 'achievement.approve', label: 'Approve achievement for commission', description: 'Sign off a month\'s sales figure so its commission can reach payroll' },
  { key: 'invoices.void', label: 'Void an invoice', description: 'Strike out a duplicate or wrong invoice at any time, not just on the day' },
  { key: 'expenses.approve', label: 'Approve fuel and food claims', description: 'Approve or reject expense claims so they are reimbursed' },
  { key: 'payroll.view', label: 'View payroll', description: 'See payslips and attendance for everyone on the payroll' },
  { key: 'payroll.manage', label: 'Manage payroll', description: 'Set salaries, allowances, attendance criteria and commission bands' },
  { key: 'payroll.override_day', label: 'Count a short day as worked', description: 'Grant a paid working day where the activity count was not met' },
  { key: 'vat.manage', label: 'Manage VAT settings', description: "Change the company's own VAT details and the tax invoice number format" },
  { key: 'invoice_branding.manage', label: 'Change the invoice header', description: 'Change the company name, address and logo printed on ordinary invoices' },
  { key: 'vat.register_customer', label: 'Register a VAT customer', description: 'Record a customer\'s VAT and business registration details and certificates' },
];
