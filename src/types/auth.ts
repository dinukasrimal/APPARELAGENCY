
export interface User {
  id: string;
  name: string;
  email: string;
  // 'area_manager' works across the agencies allocated to them, with the same
  // customers, stock and orders as those agencies' own staff.
  role: 'agency' | 'superuser' | 'agent' | 'area_manager';
  agencyId?: string;
  agencyName?: string;
}

export type UserRole = User['role'];

export interface LoginCredentials {
  email: string;
  password: string;
}
