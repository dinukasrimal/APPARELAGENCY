import { useState } from 'react';
import { User } from '@/types/auth';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ArrowLeft, BarChart3, Calendar, TrendingUp, FileText, Users, WalletCards, Receipt, Ban } from 'lucide-react';
import EnhancedReports from './EnhancedReports';
import DailyLogReport from './DailyLogReport';
import CategorySizeInvoiceReport from './CategorySizeInvoiceReport';
import CustomerEngagementReport from './CustomerEngagementReport';
import AgingOutstandingReport from './AgingOutstandingReport';
import SalesReport from './SalesReport';
import CancellationsReport from './CancellationsReport';

interface ReportsProps {
  user: User;
  onBack: () => void;
}

type ReportType = 'main' | 'enhanced' | 'daily-log' | 'category-size' | 'customer-engagement' | 'aging-outstanding' | 'sales-report' | 'cancellations';

const Reports = ({ user, onBack }: ReportsProps) => {
  const [activeReport, setActiveReport] = useState<ReportType>('main');

  const reportOptions = [
    {
      id: 'enhanced',
      title: 'Enhanced Daily Report',
      description: 'Comprehensive analytics with sales metrics, customer onboarding, and performance insights',
      icon: TrendingUp,
      color: 'bg-blue-500',
    },
    {
      id: 'daily-log',
      title: 'Daily Activity Log',
      description: 'Track daily activities with GPS coordinates, timestamps, and photo documentation',
      icon: Calendar,
      color: 'bg-green-500',
    },
    {
      id: 'category-size',
      title: 'Category & Size Invoice Report',
      description: 'Invoice analysis by product category and size with date and customer filtering',
      icon: BarChart3,
      color: 'bg-purple-500',
    },
    {
      id: 'customer-engagement',
      title: 'Customer Engagement Analytics',
      description: 'Analyze customer engagement, lead conversion rates, and non-productive visit effectiveness',
      icon: Users,
      color: 'bg-orange-500',
    },
    {
      id: 'aging-outstanding',
      title: 'Aging Outstanding Report',
      description: 'Review outstanding invoices by 30, 60, 90, 120, and 120+ day aging buckets',
      icon: WalletCards,
      color: 'bg-cyan-500',
    },
    {
      id: 'sales-report',
      title: 'Sales Report',
      description: 'Customer invoice summary for a date range with Excel pivot download showing all invoice numbers',
      icon: Receipt,
      color: 'bg-emerald-500',
    },
    // Agents cancel their own mistakes without approval, so head office needs
    // somewhere to see what was cancelled and why.
    ...(user.role === 'superuser' ? [{
      id: 'cancellations',
      title: 'Cancelled Bills & Orders',
      description: 'Every invoice and sales order an agent cancelled, with the reason, who did it and how long after raising it',
      icon: Ban,
      color: 'bg-red-500',
    }] : []),
  ];

  const renderActiveReport = () => {
    switch (activeReport) {
      case 'enhanced':
        return <EnhancedReports user={user} onBack={() => setActiveReport('main')} />;
      case 'daily-log':
        return <DailyLogReport user={user} onBack={() => setActiveReport('main')} />;
      case 'category-size':
        return <CategorySizeInvoiceReport user={user} onBack={() => setActiveReport('main')} />;
      case 'customer-engagement':
        return <CustomerEngagementReport user={user} onBack={() => setActiveReport('main')} />;
      case 'aging-outstanding':
        return <AgingOutstandingReport user={user} onBack={() => setActiveReport('main')} />;
      case 'sales-report':
        return <SalesReport user={user} onBack={() => setActiveReport('main')} />;
      case 'cancellations':
        return (
          <div>
            <Button variant="ghost" className="m-4" onClick={() => setActiveReport('main')}>
              <ArrowLeft className="h-4 w-4 mr-2" />
              Back
            </Button>
            <CancellationsReport user={user} />
          </div>
        );
      default:
        return null;
    }
  };

  if (activeReport !== 'main') {
    return renderActiveReport();
  }

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center gap-4">
        <Button variant="ghost" onClick={onBack}>
          <ArrowLeft className="h-4 w-4 mr-2" />
          Back
        </Button>
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-gray-900">Reports & Analytics</h1>
          <p className="text-gray-600">Access comprehensive business reports and insights</p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {reportOptions.map((report) => (
          <Card 
            key={report.id} 
            className="cursor-pointer hover:shadow-lg transition-shadow duration-200 group"
            onClick={() => setActiveReport(report.id as ReportType)}
          >
            <CardHeader className="pb-3">
              <div className="flex items-center gap-3">
                <div className={`p-2 rounded-lg ${report.color} text-white group-hover:scale-110 transition-transform duration-200`}>
                  <report.icon className="h-5 w-5" />
                </div>
                <div>
                  <CardTitle className="text-lg group-hover:text-blue-600 transition-colors">
                    {report.title}
                  </CardTitle>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <CardDescription className="text-sm text-gray-600 leading-relaxed">
                {report.description}
              </CardDescription>
              <Button 
                variant="outline" 
                size="sm" 
                className="mt-4 w-full group-hover:bg-blue-50 group-hover:border-blue-200"
              >
                <FileText className="h-4 w-4 mr-2" />
                View Report
              </Button>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="mt-8 p-6 bg-gray-50 rounded-lg">
        <h3 className="text-lg font-semibold text-gray-900 mb-2">Quick Tips</h3>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 text-sm text-gray-600">
          <div>
            <strong>Enhanced Daily Report:</strong> Best for tracking overall business performance and KPI monitoring.
          </div>
          <div>
            <strong>Daily Activity Log:</strong> Perfect for field sales tracking and activity verification.
          </div>
          <div>
            <strong>Category & Size Report:</strong> Ideal for inventory insights and sales analysis by product attributes.
          </div>
          <div>
            <strong>Customer Engagement Analytics:</strong> Essential for analyzing lead conversion and sales team effectiveness.
          </div>
          <div>
            <strong>Aging Outstanding Report:</strong> Track overdue invoice balances and cheque impact on outstanding amounts.
          </div>
        </div>
      </div>
    </div>
  );
};

export default Reports;
