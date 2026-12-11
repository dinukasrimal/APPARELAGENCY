
export interface User {
  id: string;
  name: string;
  email: string;
  // 'area_manager' works across the agencies allocated to them, with the same
  // customers, stock and orders as those agencies' own staff.
  // 'sales_manager' signs off what reps achieved and voids duplicate invoices.
  // What either may actually do is decided by permissions, not by this value.
  role: 'agency' | 'superuser' | 'agent' | 'area_manager' | 'sales_manager';
  agencyId?: string;
  agencyName?: string;
}

export type UserRole = User['role'];

export interface LoginCredentials {
  email: string;
  password: string;
}
