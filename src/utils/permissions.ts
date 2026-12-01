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
  { key: 'no_pay_day.mark', label: 'Mark a no-pay day', description: 'Decide that a day does not count as worked' },
];
