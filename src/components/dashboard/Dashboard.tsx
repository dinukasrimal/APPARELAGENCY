import { useState, lazy, Suspense, memo } from 'react';
import { User } from '@/types/auth';
import { Button } from '@/components/ui/button';
import { LogOut } from 'lucide-react';
import Sidebar from './Sidebar';
import DashboardStats from './DashboardStats';
import DashboardMapLeaflet from './DashboardMapLeaflet';
import ExternalInventory from '@/components/inventory/ExternalInventory';
import ModuleErrorBoundary from '@/components/common/ModuleErrorBoundary';
import LocationRequestResponder from '@/components/location/LocationRequestResponder';
import BackgroundLocationSetup from '@/components/location/BackgroundLocationSetup';

// Lazy load heavy components to improve initial load time
const CustomerManagement = lazy(() => import('@/components/customers/DuplicatePreventionCustomerManagement'));
const ProductSidebarView = lazy(() => import('@/components/products/ProductSidebarView'));
const SalesOrders = lazy(() => import('@/components/sales/SalesOrders'));
const PurchaseOrders = lazy(() => import('@/components/purchase/PurchaseOrders'));
const NonProductiveVisits = lazy(() => import('@/components/visits/NonProductiveVisits'));
const TimeTracking = lazy(() => import('@/components/visits/TimeTracking'));
const QuarterlyTargetsManagement = lazy(() => import('@/components/targets/QuarterlyTargetsManagement'));
const UserManagement = lazy(() => import('@/components/admin/UserManagement'));
const OdooPartnerMapping = lazy(() => import('@/components/admin/OdooPartnerMapping'));
const SuperuserApprovalManagement = lazy(() => import('@/components/sales/SuperuserApprovalManagement'));
const DiscountManagement = lazy(() => import('@/components/admin/DiscountManagement'));
const UserFeatureAccess = lazy(() => import('@/components/admin/UserFeatureAccess'));
const SetTargets = lazy(() => import('@/components/targets/SetTargets'));
const ExpenseAuditReport = lazy(() => import('@/components/reports/ExpenseAuditReport'));
const Payroll = lazy(() => import('@/components/payroll/Payroll'));
const PayrollSettings = lazy(() => import('@/components/payroll/PayrollSettings'));
const MyPayslip = lazy(() => import('@/components/payroll/MyPayslip'));
const ExpenseApprovals = lazy(() => import('@/components/payroll/ExpenseApprovals'));
const VatSettings = lazy(() => import('@/components/admin/VatSettings'));
const InvoiceBrandingSettings = lazy(() => import('@/components/admin/InvoiceBrandingSettings'));
const AgencyPricingConfiguration = lazy(() => import('@/components/admin/AgencyPricingConfiguration'));
const SimpleCompanyReturns = lazy(() => import('@/components/returns/SimpleCompanyReturns'));
const Reports = lazy(() => import('@/components/reports/Reports'));
const Collections = lazy(() => import('@/components/collections/Collections'));
const Assets = lazy(() => import('@/components/assets/Assets'));
const ReturnChequesLodge = lazy(() => import('@/components/cheques/ReturnChequesLodge'));
const FuelExpenses = lazy(() => import('@/components/visits/FuelExpenses'));
const PONotificationSettings = lazy(() => import('@/components/admin/PONotificationSettings'));

interface DashboardProps {
  user: User;
  onLogout: () => void;
}

const Dashboard = memo(({ user, onLogout }: DashboardProps) => {
  const [activeModule, setActiveModule] = useState('dashboard');
  const [sidebarOpen, setSidebarOpen] = useState(false);

  // Loading component for lazy-loaded modules
  const ModuleLoader = () => (
    <div className="flex items-center justify-center h-64">
      <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
      <span className="ml-3 text-gray-600">Loading module...</span>
    </div>
  );

  const renderActiveModule = () => {
    switch (activeModule) {
      case 'customers':
        return (
          <Suspense fallback={<ModuleLoader />}>
            <CustomerManagement user={user} />
          </Suspense>
        );
      case 'assets':
        return (
          <Suspense fallback={<ModuleLoader />}>
            <Assets user={user} />
          </Suspense>
        );
      case 'products':
        return (
          <Suspense fallback={<ModuleLoader />}>
            <ProductSidebarView user={user} />
          </Suspense>
        );
      case 'sales':
        return (
          <Suspense fallback={<ModuleLoader />}>
            <SalesOrders user={user} />
          </Suspense>
        );
      case 'purchase':
        return (
          <Suspense fallback={<ModuleLoader />}>
            <PurchaseOrders user={user} />
          </Suspense>
        );
      case 'inventory':
        return (
          <ModuleErrorBoundary moduleName="Inventory">
            <ExternalInventory user={user} />
          </ModuleErrorBoundary>
        );
      case 'non-productive-visits':
        return (
          <Suspense fallback={<ModuleLoader />}>
            <NonProductiveVisits user={user} />
          </Suspense>
        );
      case 'time-tracking':
        return (
          <Suspense fallback={<ModuleLoader />}>
            <TimeTracking user={user} />
          </Suspense>
        );
      case 'company-returns':
        return (
          <Suspense fallback={<ModuleLoader />}>
            <SimpleCompanyReturns user={user} />
          </Suspense>
        );
      case 'targets':
        return (
          <Suspense fallback={<ModuleLoader />}>
            <QuarterlyTargetsManagement user={user} />
          </Suspense>
        );
      case 'target-setup':
        return (
          <Suspense fallback={<ModuleLoader />}>
            <SetTargets user={user} />
          </Suspense>
        );
      case 'expense-audit':
        return (
          <Suspense fallback={<ModuleLoader />}>
            <ExpenseAuditReport user={user} />
          </Suspense>
        );
      case 'vat-settings':
        return (
          <Suspense fallback={<ModuleLoader />}>
            <VatSettings user={user} />
          </Suspense>
        );
      case 'invoice-branding':
        return (
          <Suspense fallback={<ModuleLoader />}>
            <InvoiceBrandingSettings user={user} />
          </Suspense>
        );
      case 'my-payslip':
        return (
          <Suspense fallback={<ModuleLoader />}>
            <MyPayslip user={user} />
          </Suspense>
        );
      case 'payroll':
        return (
          <Suspense fallback={<ModuleLoader />}>
            <Payroll user={user} />
          </Suspense>
        );
      case 'expense-approvals':
        return (
          <Suspense fallback={<ModuleLoader />}>
            <ExpenseApprovals user={user} />
          </Suspense>
        );
      case 'payroll-settings':
        return (
          <Suspense fallback={<ModuleLoader />}>
            <PayrollSettings user={user} />
          </Suspense>
        );
      case 'user-management':
        return (
          <Suspense fallback={<ModuleLoader />}>
            <UserManagement user={user} />
          </Suspense>
        );
      case 'partner-mapping':
        return (
          <Suspense fallback={<ModuleLoader />}>
            <OdooPartnerMapping user={user} />
          </Suspense>
        );
      case 'approval-management':
        return (
          <Suspense fallback={<ModuleLoader />}>
            <SuperuserApprovalManagement user={user} />
          </Suspense>
        );
      case 'discount-management':
        return (
          <Suspense fallback={<ModuleLoader />}>
            <DiscountManagement />
          </Suspense>
        );
      case 'agency-feature-access':
        return (
          <Suspense fallback={<ModuleLoader />}>
            <UserFeatureAccess user={user} />
          </Suspense>
        );
      case 'agency-pricing-configuration':
        return (
          <Suspense fallback={<ModuleLoader />}>
            <AgencyPricingConfiguration user={user} onBack={() => setActiveModule('dashboard')} />
          </Suspense>
        );
      case 'po-notification-settings':
        return (
          <Suspense fallback={<ModuleLoader />}>
            <PONotificationSettings user={user} onBack={() => setActiveModule('dashboard')} />
          </Suspense>
        );
      case 'reports':
        return (
          <Suspense fallback={<ModuleLoader />}>
            <Reports user={user} onBack={() => setActiveModule('dashboard')} />
          </Suspense>
        );
      case 'collections':
        return (
          <Suspense fallback={<ModuleLoader />}>
            <Collections user={user} />
          </Suspense>
        );
      case 'return-cheques':
        return (
          <Suspense fallback={<ModuleLoader />}>
            <ReturnChequesLodge user={user} onBack={() => setActiveModule('dashboard')} />
          </Suspense>
        );
      case 'fuel-expenses':
        return (
          <Suspense fallback={<ModuleLoader />}>
            <FuelExpenses user={user} />
          </Suspense>
        );
      default:
        return (
          <div className="space-y-6">
            <DashboardStats user={user} />
            <DashboardMapLeaflet user={user} />
          </div>
        );
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-blue-50 to-indigo-100 flex w-full">
      {/* Mounted for the whole session (not tied to a module) so a location
          check from head office is answered whichever screen is open. */}
      {user.role !== 'superuser' && <LocationRequestResponder userId={user.id} />}
      {/* Registers the phone so a check can also be answered with the app
          closed, and explains that to the agent before asking for it. */}
      {user.role !== 'superuser' && <BackgroundLocationSetup userId={user.id} />}
      <Sidebar 
        user={user}
        activeModule={activeModule}
        onModuleChange={setActiveModule}
        isOpen={sidebarOpen}
        onToggle={() => setSidebarOpen(!sidebarOpen)}
      />
      
      <div className="flex-1 flex flex-col">
        {/* Modern Header */}
        <header className="bg-white/80 backdrop-blur-sm border-b border-white/20 shadow-sm px-3 md:px-6 py-3 md:py-4">
          <div className="flex justify-between items-center">
            <div>
              <h1 className="text-xl md:text-2xl font-bold bg-gradient-to-r from-blue-600 to-purple-600 bg-clip-text text-transparent">
                {activeModule.charAt(0).toUpperCase() + activeModule.slice(1).replace('-', ' ')}
              </h1>
            </div>
            
            <Button 
              variant="outline" 
              onClick={onLogout}
              className="group flex items-center gap-2 text-sm font-medium bg-white/90 border-slate-200 hover:bg-slate-50 hover:border-slate-300 rounded-xl transition-all duration-200"
              size="sm"
            >
              <LogOut className="h-4 w-4 group-hover:scale-110 transition-transform duration-200" />
              Logout
            </Button>
          </div>
        </header>

        {/* Main Content */}
        <main className="flex-1 overflow-auto">
          {renderActiveModule()}
        </main>
      </div>
    </div>
  );
});

Dashboard.displayName = 'Dashboard';

export default Dashboard;
