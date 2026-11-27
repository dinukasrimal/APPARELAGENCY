
import { useState, useEffect } from 'react';
import { User } from '@/types/auth';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Calendar, Users, ShoppingCart, AlertTriangle, Download, TrendingUp, Percent, ArrowLeft, MapPin, Receipt, DollarSign, Truck, Map as MapIcon } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { fetchAllSupabaseRows } from '@/utils/supabasePagination';
import { getDisplayInvoiceNumber } from '@/utils/invoiceNumber';

interface Agency {
  id: string;
  name: string;
}

interface ReportMetrics {
  customersOnboarded: number;
  salesConversionRate: number;
  totalCustomers: number;
  customersWithSales: number;
  nonProductiveVisits: number;
  totalSalesOrders: number;
}

interface OdometerDetail {
  timeTrackingId: string;
  userId: string;
  userName: string;
  clockInKm: number | null;
  clockOutKm: number | null;
  totalKm: number;
}

interface CustomerOnboardedDetail {
  id: string;
  name: string;
  createdAt: string | null;
  createdBy: string | null;
  createdByName: string;
}

interface NonProductiveDetail {
  id: string;
  customerName: string | null;
  reason: string;
  potentialCustomer: string | null;
  createdAt: string;
  userId: string;
  userName: string;
}

interface ExpenseDetail {
  id: string;
  category: string;
  amount: number;
  notes: string | null;
  occurredAt: string;
  userId: string;
  userName: string;
}

interface SalesOrderDetail {
  id: string;
  customerName: string;
  orderNumber: string | null;
  status: string | null;
  total: number;
  createdAt: string;
  createdBy: string | null;
  createdByName: string;
}

interface InternalInvoiceDetail {
  id: string;
  invoiceNumber: string | null;
  customerName: string;
  total: number;
  createdAt: string;
  createdBy: string | null;
  createdByName: string;
}

interface CollectionDetail {
  id: string;
  customerName: string;
  totalAmount: number;
  paymentMethod: string;
  cashAmount: number;
  chequeAmount: number;
  notes: string | null;
  createdAt: string;
  createdByName: string;
  lat: number | null;
  lng: number | null;
}

interface DeliveryDetail {
  id: string;
  invoiceId: string;
  customerName: string;
  status: string;
  receivedByName: string | null;
  deliveryNotes: string | null;
  deliveredAt: string | null;
  lat: number | null;
  lng: number | null;
}

interface GpsPoint {
  lat: number;
  lng: number;
  label: string;
  type: string;
}

interface DailySummary {
  date: string;
  totalKm: number;
  totalExpenses: number;
  totalSales: number;
  internalInvoiceValue: number;
  internalInvoiceCount: number;
  customersOnboardedDetails: CustomerOnboardedDetail[];
  nonProductiveDetails: NonProductiveDetail[];
  odometerDetails: OdometerDetail[];
  expenseDetails: ExpenseDetail[];
  salesOrderDetails: SalesOrderDetail[];
  internalInvoiceDetails: InternalInvoiceDetail[];
  collectionDetails: CollectionDetail[];
  collectionTotal: number;
  deliveryDetails: DeliveryDetail[];
  gpsPoints: GpsPoint[];
}

interface EnhancedReportsProps {
  user: User;
  onBack: () => void;
}

const EnhancedReports = ({ user, onBack }: EnhancedReportsProps) => {
  const [startDate, setStartDate] = useState(() => {
    const d = new Date();
    d.setMonth(d.getMonth() - 3);
    return d.toISOString().split('T')[0];
  });
  const [periodMonths, setPeriodMonths] = useState<number | null>(3);
  const [endDate, setEndDate] = useState(new Date().toISOString().split('T')[0]);

  // Business trends need months, not days, so the presets are month ranges.
  const applyPeriodPreset = (months: number) => {
    const today = new Date();
    const from = new Date(today);
    from.setMonth(from.getMonth() - months);
    setPeriodMonths(months);
    setStartDate(from.toISOString().split('T')[0]);
    setEndDate(today.toISOString().split('T')[0]);
  };
  const [selectedAgency, setSelectedAgency] = useState<string>(user.role === 'superuser' ? '' : user.agencyId || '');
  const [agencies, setAgencies] = useState<Agency[]>([]);
  const [metrics, setMetrics] = useState<ReportMetrics>({
    customersOnboarded: 0,
    salesConversionRate: 0,
    totalCustomers: 0,
    customersWithSales: 0,
    nonProductiveVisits: 0,
    totalSalesOrders: 0
  });
  const [dailySummaries, setDailySummaries] = useState<DailySummary[]>([]);
  const [summaryTotals, setSummaryTotals] = useState({
    totalKm: 0,
    totalExpenses: 0,
    totalSales: 0,
    internalInvoiceValue: 0,
    internalInvoiceCount: 0,
    totalCollections: 0,
  });
  const [loading, setLoading] = useState(false);
  const { toast } = useToast();

  useEffect(() => {
    if (user.role === 'superuser') {
      fetchAgencies();
    } else {
      setSelectedAgency(user.agencyId!);
    }
  }, [user]);

  useEffect(() => {
    if (selectedAgency && startDate && endDate) {
      fetchReportData();
    } else {
      setDailySummaries([]);
      setSummaryTotals({ totalKm: 0, totalExpenses: 0, totalSales: 0, internalInvoiceValue: 0, internalInvoiceCount: 0, totalCollections: 0 });
    }
  }, [selectedAgency, startDate, endDate]);

  const toDateKey = (value: string) => {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  };

  const formatDateLabel = (dateKey: string) => {
    const date = new Date(`${dateKey}T00:00:00`);
    return date.toLocaleDateString();
  };

  const formatCurrency = (value: number) => {
    return `LKR ${Number(value || 0).toLocaleString()}`;
  };

  const fetchAgencies = async () => {
    try {
      const { data, error } = await supabase
        .from('agencies')
        .select('id, name')
        .order('name');
      
      if (error) throw error;
      setAgencies(data || []);
    } catch (error) {
      console.error('Error fetching agencies:', error);
      toast({
        title: "Error",
        description: "Failed to fetch agencies",
        variant: "destructive",
      });
    }
  };

  const fetchReportData = async () => {
    if (!selectedAgency) return;
    setLoading(true);
    try {
      const startDateTime = `${startDate}T00:00:00`;
      const endDateTime = `${endDate}T23:59:59`;

      const [
        customersOnboardedRes,
        totalCustomersRes,
        customersWithSalesRes,
        nonProductiveVisitsRes,
        timeTrackingRes,
        expensesRes,
        salesOrdersRes,
        customersDetailRes,
        nonProductiveDetailRes,
        deliveriesRes,
        collectionsRes,
      ] = await Promise.all([
        supabase
          .from('customers')
          .select('*', { count: 'exact', head: true })
          .eq('agency_id', selectedAgency)
          .gte('created_at', startDateTime)
          .lte('created_at', endDateTime),
        supabase
          .from('customers')
          .select('*', { count: 'exact', head: true })
          .eq('agency_id', selectedAgency),
        supabase
          .from('sales_orders')
          .select('customer_id')
          .eq('agency_id', selectedAgency)
          .not('customer_id', 'is', null),
        supabase
          .from('non_productive_visits')
          .select('*', { count: 'exact', head: true })
          .eq('agency_id', selectedAgency)
          .gte('created_at', startDateTime)
          .lte('created_at', endDateTime),
        supabase
          .from('time_tracking')
          .select('id, date, user_id')
          .eq('agency_id', selectedAgency)
          .gte('date', startDate)
          .lte('date', endDate),
        supabase
          .from('agency_expenses')
          .select('id, category, amount, notes, occurred_at, user_id')
          .eq('agency_id', selectedAgency)
          .gte('occurred_at', startDateTime)
          .lte('occurred_at', endDateTime),
        supabase
          .from('sales_orders')
          .select('id, customer_name, order_number, status, total, created_at, created_by, latitude, longitude')
          .is('cancelled_at', null)
          .eq('agency_id', selectedAgency)
          .gte('created_at', startDateTime)
          .lte('created_at', endDateTime),
        supabase
          .from('customers')
          .select('id, name, created_at, created_by')
          .eq('agency_id', selectedAgency)
          .gte('created_at', startDateTime)
          .lte('created_at', endDateTime),
        supabase
          .from('non_productive_visits')
          .select('id, customer_name, reason, potential_customer, created_at, user_id, latitude, longitude')
          .eq('agency_id', selectedAgency)
          .gte('created_at', startDateTime)
          .lte('created_at', endDateTime),
        supabase
          .from('deliveries')
          .select('id, invoice_id, status, received_by_name, delivery_notes, delivered_at, delivery_latitude, delivery_longitude, invoices(customer_name)')
          .eq('agency_id', selectedAgency)
          .gte('delivered_at', startDateTime)
          .lte('delivered_at', endDateTime),
        supabase
          .from('collections')
          .select('id, customer_name, total_amount, payment_method, cash_amount, cheque_amount, notes, created_at, created_by, latitude, longitude')
          .eq('agency_id', selectedAgency)
          .gte('created_at', startDateTime)
          .lte('created_at', endDateTime),
      ]);

      if (customersOnboardedRes.error) throw customersOnboardedRes.error;
      if (totalCustomersRes.error) throw totalCustomersRes.error;
      if (customersWithSalesRes.error) throw customersWithSalesRes.error;
      if (nonProductiveVisitsRes.error) throw nonProductiveVisitsRes.error;
      if (timeTrackingRes.error) throw timeTrackingRes.error;
      if (expensesRes.error) throw expensesRes.error;
      if (salesOrdersRes.error) throw salesOrdersRes.error;
      if (customersDetailRes.error) throw customersDetailRes.error;
      if (nonProductiveDetailRes.error) throw nonProductiveDetailRes.error;
      if (deliveriesRes.error) console.warn('Deliveries fetch failed:', deliveriesRes.error.message);
      if (collectionsRes.error) console.warn('Collections fetch failed:', collectionsRes.error.message);

      const internalInvoices = await fetchAllSupabaseRows<{
        id: string;
        invoice_number: string | null;
        customer_name: string;
        total: number | null;
        created_at: string;
        created_by: string | null;
        latitude: number | null;
        longitude: number | null;
      }>(() =>
        supabase
          .from('invoices')
          .select('id, invoice_number, customer_name, total, created_at, created_by, latitude, longitude')
          .is('cancelled_at', null)
          .eq('agency_id', selectedAgency)
          .gte('created_at', startDateTime)
          .lte('created_at', endDateTime)
      );

      const timeTracking = timeTrackingRes.data || [];
      const expenses = expensesRes.data || [];
      const salesOrders = salesOrdersRes.data || [];
      const customersDetail = customersDetailRes.data || [];
      const nonProductiveDetail = nonProductiveDetailRes.data || [];
      const deliveries = deliveriesRes.data || [];
      const collections = collectionsRes.data || [];

      let odometerEntries: Array<{
        time_tracking_id: string;
        odometer_km: number;
        created_at: string | null;
        user_id: string;
      }> = [];

      if (timeTracking.length > 0) {
        const { data, error } = await supabase
          .from('time_tracking_odometer_entries')
          .select('time_tracking_id, odometer_km, created_at, user_id')
          .in('time_tracking_id', timeTracking.map((record) => record.id));

        if (error) throw error;
        odometerEntries = data || [];
      }

      const userIds = new Set<string>();
      timeTracking.forEach((record) => record.user_id && userIds.add(record.user_id));
      expenses.forEach((expense) => expense.user_id && userIds.add(expense.user_id));
      salesOrders.forEach((order) => order.created_by && userIds.add(order.created_by));
      internalInvoices.forEach((invoice) => invoice.created_by && userIds.add(invoice.created_by));
      customersDetail.forEach((customer) => customer.created_by && userIds.add(customer.created_by));
      nonProductiveDetail.forEach((visit) => visit.user_id && userIds.add(visit.user_id));
      collections.forEach((col) => col.created_by && userIds.add(col.created_by));

      const { data: profilesData, error: profilesError } = userIds.size
        ? await supabase.from('profiles').select('id, name').in('id', Array.from(userIds))
        : { data: [], error: null };

      if (profilesError) throw profilesError;

      const userNameById = new Map(
        (profilesData || []).map((profile) => [profile.id, profile.name])
      );

      const summaryMap = new Map<string, DailySummary>();
      const getSummary = (date: string) => {
        if (!summaryMap.has(date)) {
          summaryMap.set(date, {
            date,
            totalKm: 0,
            totalExpenses: 0,
            totalSales: 0,
            internalInvoiceValue: 0,
            internalInvoiceCount: 0,
            customersOnboardedDetails: [],
            nonProductiveDetails: [],
            odometerDetails: [],
            expenseDetails: [],
            salesOrderDetails: [],
            internalInvoiceDetails: [],
            collectionDetails: [],
            collectionTotal: 0,
            deliveryDetails: [],
            gpsPoints: [],
          });
        }
        return summaryMap.get(date)!;
      };

      const odometerByTracking = new Map<string, Array<{
        odometerKm: number;
        createdAt: string | null;
        userId: string;
      }>>();

      odometerEntries.forEach((entry) => {
        const list = odometerByTracking.get(entry.time_tracking_id) || [];
        list.push({
          odometerKm: Number(entry.odometer_km),
          createdAt: entry.created_at,
          userId: entry.user_id,
        });
        odometerByTracking.set(entry.time_tracking_id, list);
      });

      timeTracking.forEach((record) => {
        const entries = odometerByTracking.get(record.id) || [];
        if (entries.length === 0) return;

        const sortedEntries = entries.slice().sort((a, b) => {
          const aTime = a.createdAt ? new Date(a.createdAt).getTime() : 0;
          const bTime = b.createdAt ? new Date(b.createdAt).getTime() : 0;
          return aTime - bTime;
        });

        const firstEntry = sortedEntries[0];
        const lastEntry = sortedEntries[sortedEntries.length - 1];
        const clockInKm = firstEntry?.odometerKm ?? null;
        const clockOutKm = lastEntry?.odometerKm ?? null;
        const totalKm = clockInKm !== null && clockOutKm !== null
          ? Math.max(0, clockOutKm - clockInKm)
          : 0;

        const summary = getSummary(record.date);
        summary.totalKm += totalKm;
        summary.odometerDetails.push({
          timeTrackingId: record.id,
          userId: record.user_id,
          userName: userNameById.get(record.user_id) || 'Unknown',
          clockInKm,
          clockOutKm,
          totalKm,
        });
      });

      expenses.forEach((expense) => {
        const dateKey = toDateKey(expense.occurred_at);
        if (!dateKey) return;
        const summary = getSummary(dateKey);
        summary.totalExpenses += Number(expense.amount || 0);
        summary.expenseDetails.push({
          id: expense.id,
          category: expense.category,
          amount: Number(expense.amount || 0),
          notes: expense.notes,
          occurredAt: expense.occurred_at,
          userId: expense.user_id,
          userName: userNameById.get(expense.user_id) || 'Unknown',
        });
      });

      customersDetail.forEach((customer) => {
        if (!customer.created_at) return;
        const dateKey = toDateKey(customer.created_at);
        if (!dateKey) return;
        const summary = getSummary(dateKey);
        summary.customersOnboardedDetails.push({
          id: customer.id,
          name: customer.name,
          createdAt: customer.created_at,
          createdBy: customer.created_by,
          createdByName: customer.created_by ? (userNameById.get(customer.created_by) || 'Unknown') : 'Unknown',
        });
      });

      nonProductiveDetail.forEach((visit) => {
        const dateKey = toDateKey(visit.created_at);
        if (!dateKey) return;
        const summary = getSummary(dateKey);
        summary.nonProductiveDetails.push({
          id: visit.id,
          customerName: visit.customer_name,
          reason: visit.reason,
          potentialCustomer: visit.potential_customer,
          createdAt: visit.created_at,
          userId: visit.user_id,
          userName: userNameById.get(visit.user_id) || 'Unknown',
        });
        if (visit.latitude && visit.longitude) {
          summary.gpsPoints.push({
            lat: Number(visit.latitude),
            lng: Number(visit.longitude),
            label: `Non-Productive: ${visit.customer_name || visit.potential_customer || visit.reason || ''}`,
            type: 'non_productive',
          });
        }
      });

      salesOrders.forEach((order) => {
        const dateKey = toDateKey(order.created_at);
        if (!dateKey) return;
        const summary = getSummary(dateKey);
        summary.totalSales += Number(order.total || 0);
        summary.salesOrderDetails.push({
          id: order.id,
          customerName: order.customer_name,
          orderNumber: order.order_number,
          status: order.status,
          total: Number(order.total || 0),
          createdAt: order.created_at,
          createdBy: order.created_by,
          createdByName: order.created_by ? (userNameById.get(order.created_by) || 'Unknown') : 'Unknown',
        });
        if (order.latitude && order.longitude) {
          summary.gpsPoints.push({
            lat: Number(order.latitude),
            lng: Number(order.longitude),
            label: `Order: ${order.customer_name}`,
            type: 'order',
          });
        }
      });

      const selectedAgencyName = agencies.find((agency) => agency.id === selectedAgency)?.name || user.agencyName || '';
      internalInvoices.forEach((invoice, index) => {
        const dateKey = toDateKey(invoice.created_at);
        if (!dateKey) return;
        const summary = getSummary(dateKey);
        const total = Number(invoice.total || 0);
        summary.internalInvoiceValue += total;
        summary.internalInvoiceCount += 1;
        summary.internalInvoiceDetails.push({
          id: invoice.id,
          invoiceNumber: getDisplayInvoiceNumber(invoice.invoice_number, index + 1, selectedAgencyName, selectedAgency),
          customerName: invoice.customer_name,
          total,
          createdAt: invoice.created_at,
          createdBy: invoice.created_by,
          createdByName: invoice.created_by ? (userNameById.get(invoice.created_by) || 'Unknown') : 'Unknown',
        });
        if (invoice.latitude && invoice.longitude) {
          summary.gpsPoints.push({
            lat: Number(invoice.latitude),
            lng: Number(invoice.longitude),
            label: `Invoice: ${invoice.customer_name}`,
            type: 'invoice',
          });
        }
      });

      deliveries.forEach((delivery) => {
        const dateKey = delivery.delivered_at ? toDateKey(delivery.delivered_at) : null;
        if (!dateKey) return;
        const summary = getSummary(dateKey);
        const customerName = (delivery.invoices as any)?.customer_name || '';
        summary.deliveryDetails.push({
          id: delivery.id,
          invoiceId: delivery.invoice_id || '',
          customerName,
          status: delivery.status || '',
          receivedByName: delivery.received_by_name ?? null,
          deliveryNotes: delivery.delivery_notes ?? null,
          deliveredAt: delivery.delivered_at ?? null,
          lat: delivery.delivery_latitude != null ? Number(delivery.delivery_latitude) : null,
          lng: delivery.delivery_longitude != null ? Number(delivery.delivery_longitude) : null,
        });
        if (delivery.delivery_latitude && delivery.delivery_longitude) {
          summary.gpsPoints.push({
            lat: Number(delivery.delivery_latitude),
            lng: Number(delivery.delivery_longitude),
            label: `Delivery: ${customerName || delivery.invoice_id || ''}`,
            type: 'delivery',
          });
        }
      });

      collections.forEach((col) => {
        const dateKey = toDateKey(col.created_at);
        if (!dateKey) return;
        const summary = getSummary(dateKey);
        const amount = Number(col.total_amount || 0);
        summary.collectionTotal += amount;
        summary.collectionDetails.push({
          id: col.id,
          customerName: col.customer_name || '',
          totalAmount: amount,
          paymentMethod: col.payment_method || '',
          cashAmount: Number(col.cash_amount || 0),
          chequeAmount: Number(col.cheque_amount || 0),
          notes: col.notes ?? null,
          createdAt: col.created_at,
          createdByName: col.created_by ? (userNameById.get(col.created_by) || 'Unknown') : 'Unknown',
          lat: col.latitude != null ? Number(col.latitude) : null,
          lng: col.longitude != null ? Number(col.longitude) : null,
        });
        if (col.latitude && col.longitude) {
          summary.gpsPoints.push({
            lat: Number(col.latitude),
            lng: Number(col.longitude),
            label: `Collection: ${col.customer_name || ''} — LKR ${Number(col.total_amount || 0).toLocaleString()}`,
            type: 'collection',
          });
        }
      });

      const dailySummariesList = Array.from(summaryMap.values()).sort((a, b) =>
        b.date.localeCompare(a.date)
      );

      const totals = dailySummariesList.reduce(
        (acc, day) => {
          acc.totalKm += day.totalKm;
          acc.totalExpenses += day.totalExpenses;
          acc.totalSales += day.totalSales;
          acc.internalInvoiceValue += day.internalInvoiceValue;
          acc.internalInvoiceCount += day.internalInvoiceCount;
          acc.totalCollections += day.collectionTotal;
          return acc;
        },
        { totalKm: 0, totalExpenses: 0, totalSales: 0, internalInvoiceValue: 0, internalInvoiceCount: 0, totalCollections: 0 }
      );

      setDailySummaries(dailySummariesList);
      setSummaryTotals(totals);

      const customersOnboarded = customersOnboardedRes.count || 0;
      const totalCustomers = totalCustomersRes.count || 0;
      const uniqueCustomersWithSales = new Set(
        (customersWithSalesRes.data || []).map((order) => order.customer_id).filter(Boolean)
      ).size;
      const salesConversionRate = totalCustomers > 0
        ? (uniqueCustomersWithSales / totalCustomers) * 100
        : 0;

      setMetrics({
        customersOnboarded,
        salesConversionRate: Math.round(salesConversionRate * 100) / 100,
        totalCustomers,
        customersWithSales: uniqueCustomersWithSales,
        nonProductiveVisits: nonProductiveVisitsRes.count || 0,
        totalSalesOrders: salesOrders.length,
      });
    } catch (error) {
      console.error('Error fetching report metrics:', error);
      toast({
        title: "Error",
        description: "Failed to fetch report data",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  const openMapForDay = (gpsPoints: GpsPoint[]) => {
    if (gpsPoints.length === 0) return;

    const colorMap: Record<string, string> = {
      delivery: '#16a34a',
      invoice: '#2563eb',
      order: '#ea580c',
      collection: '#7c3aed',
      non_productive: '#dc2626',
    };

    const markers = gpsPoints.map((p) => {
      const color = colorMap[p.type] || '#6b7280';
      const safeLabel = p.label.replace(/'/g, "\\'");
      return `L.marker([${p.lat}, ${p.lng}], {
        icon: L.divIcon({
          className: '',
          html: '<div style="background:${color};width:14px;height:14px;border-radius:50%;border:2px solid white;box-shadow:0 1px 4px rgba(0,0,0,0.5)" title="${safeLabel}"></div>',
          iconSize: [14, 14], iconAnchor: [7, 7]
        })
      }).addTo(map).bindPopup('${safeLabel}')`;
    }).join(';\n');

    const boundsArr = gpsPoints.map((p) => `[${p.lat}, ${p.lng}]`).join(',');

    const legend = Object.entries({ Delivery: '#16a34a', Invoice: '#2563eb', 'Sales Order': '#ea580c', Collection: '#7c3aed', 'Non-Productive': '#dc2626' })
      .map(([label, color]) => `<span style="display:inline-flex;align-items:center;gap:4px;margin-right:12px"><span style="background:${color};width:12px;height:12px;border-radius:50%;display:inline-block"></span>${label}</span>`)
      .join('');

    const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8"/>
<title>Audit Map</title>
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css"/>
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<style>
  body{margin:0;font-family:sans-serif}
  #map{width:100vw;height:calc(100vh - 40px)}
  #legend{height:40px;display:flex;align-items:center;padding:0 16px;background:#f8fafc;border-bottom:1px solid #e2e8f0;font-size:13px}
</style>
</head>
<body>
<div id="legend">${legend}</div>
<div id="map"></div>
<script>
var map = L.map('map');
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{attribution:'© OpenStreetMap'}).addTo(map);
${markers};
map.fitBounds([${boundsArr}],{padding:[30,30]});
</script>
</body>
</html>`;

    const blob = new Blob([html], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank');
  };

  const exportPivotCSV = () => {
    const selectedAgencyName = agencies.find(a => a.id === selectedAgency)?.name || 'Unknown Agency';
    const headers = [
      'Date',
      'Type',
      'User',
      'Customer',
      'Category',
      'Order Number',
      'Status',
      'Odometer In (km)',
      'Odometer Out (km)',
      'Total Km',
      'Amount',
      'Notes',
      'Occurred At',
      'Agency',
    ];

    const rows: string[][] = [];

    dailySummaries.forEach((day) => {
      day.customersOnboardedDetails.forEach((detail) => {
        rows.push([
          day.date,
          'Customer Onboarded',
          detail.createdByName,
          detail.name,
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          detail.createdAt || '',
          selectedAgencyName,
        ]);
      });

      day.nonProductiveDetails.forEach((detail) => {
        rows.push([
          day.date,
          'Non-Productive Visit',
          detail.userName,
          detail.customerName || detail.potentialCustomer || '',
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          detail.reason,
          detail.createdAt,
          selectedAgencyName,
        ]);
      });

      day.odometerDetails.forEach((detail) => {
        rows.push([
          day.date,
          'Odometer',
          detail.userName,
          '',
          '',
          '',
          '',
          detail.clockInKm !== null ? detail.clockInKm.toString() : '',
          detail.clockOutKm !== null ? detail.clockOutKm.toString() : '',
          detail.totalKm.toString(),
          '',
          '',
          '',
          selectedAgencyName,
        ]);
      });

      day.expenseDetails.forEach((detail) => {
        rows.push([
          day.date,
          'Expense',
          detail.userName,
          '',
          detail.category,
          '',
          '',
          '',
          '',
          '',
          detail.amount.toString(),
          detail.notes || '',
          detail.occurredAt,
          selectedAgencyName,
        ]);
      });

      day.salesOrderDetails.forEach((detail) => {
        rows.push([
          day.date,
          'Sales Order',
          detail.createdByName,
          detail.customerName,
          '',
          detail.orderNumber || '',
          detail.status || '',
          '',
          '',
          '',
          detail.total.toString(),
          '',
          detail.createdAt,
          selectedAgencyName,
        ]);
      });

      day.internalInvoiceDetails.forEach((detail) => {
        rows.push([
          day.date,
          'Internal Invoice',
          detail.createdByName,
          detail.customerName,
          '',
          detail.invoiceNumber || '',
          '',
          '',
          '',
          '',
          detail.total.toString(),
          '',
          detail.createdAt,
          selectedAgencyName,
        ]);
      });
    });

    const csvContent = [headers, ...rows]
      .map(row => row.map(cell => `"${cell}"`).join(','))
      .join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv' });
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `enhanced-report-pivot-${startDate}-to-${endDate}.csv`;
    link.click();
    window.URL.revokeObjectURL(url);
  };

  const metricCards = [
    {
      title: 'Customers Onboarded',
      value: metrics.customersOnboarded,
      subtitle: `From ${startDate} to ${endDate}`,
      icon: Users,
      color: 'text-blue-600',
      bgColor: 'bg-blue-50'
    },
    {
      title: 'Sales Conversion Rate',
      value: `${metrics.salesConversionRate}%`,
      subtitle: `${metrics.customersWithSales} of ${metrics.totalCustomers} customers`,
      icon: Percent,
      color: 'text-green-600',
      bgColor: 'bg-green-50'
    },
    {
      title: 'Non-Productive Visits',
      value: metrics.nonProductiveVisits,
      subtitle: `From ${startDate} to ${endDate}`,
      icon: AlertTriangle,
      color: 'text-red-600',
      bgColor: 'bg-red-50'
    },
    {
      title: 'Sales Orders Created',
      value: metrics.totalSalesOrders,
      subtitle: `From ${startDate} to ${endDate}`,
      icon: ShoppingCart,
      color: 'text-purple-600',
      bgColor: 'bg-purple-50'
    }
  ];

  const summaryCards = [
    {
      title: 'Total KM Traveled',
      value: summaryTotals.totalKm.toLocaleString(),
      subtitle: `From ${startDate} to ${endDate}`,
      icon: MapPin,
      color: 'text-indigo-600',
      bgColor: 'bg-indigo-50'
    },
    {
      title: 'Other Expenses',
      value: formatCurrency(summaryTotals.totalExpenses),
      subtitle: `From ${startDate} to ${endDate}`,
      icon: Receipt,
      color: 'text-orange-600',
      bgColor: 'bg-orange-50'
    },
    {
      title: 'Sales Order Value',
      value: formatCurrency(summaryTotals.totalSales),
      subtitle: `From ${startDate} to ${endDate}`,
      icon: DollarSign,
      color: 'text-emerald-600',
      bgColor: 'bg-emerald-50'
    },
    {
      title: 'Internal Invoice Value',
      value: formatCurrency(summaryTotals.internalInvoiceValue),
      subtitle: `${summaryTotals.internalInvoiceCount} invoice${summaryTotals.internalInvoiceCount === 1 ? '' : 's'}`,
      icon: Receipt,
      color: 'text-cyan-600',
      bgColor: 'bg-cyan-50'
    },
    {
      title: 'Collections',
      value: formatCurrency(summaryTotals.totalCollections),
      subtitle: `From ${startDate} to ${endDate}`,
      icon: DollarSign,
      color: 'text-violet-600',
      bgColor: 'bg-violet-50'
    }
  ];

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-blue-50 to-indigo-100">
      <div className="max-w-7xl mx-auto p-4 sm:p-6 lg:p-8">
        {/* Modern Header */}
        <div className="relative mb-8">
          <div className="absolute inset-0 bg-gradient-to-r from-blue-600 to-purple-600 rounded-3xl opacity-10"></div>
          <div className="relative p-6 sm:p-8">
            <div className="flex items-center gap-4 mb-6">
              <Button variant="ghost" onClick={onBack}>
                <ArrowLeft className="h-4 w-4 mr-2" />
                Back
              </Button>
            </div>
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-6">
              <div>
                <h2 className="text-3xl sm:text-4xl font-bold bg-gradient-to-r from-blue-600 to-purple-600 bg-clip-text text-transparent mb-2">Enhanced Reports</h2>
                <p className="text-lg text-slate-600 font-medium">Comprehensive analytics with date range selection</p>
              </div>
              
              <Button 
                onClick={exportPivotCSV} 
                disabled={loading || !selectedAgency}
                className="group relative w-full sm:w-auto h-14 px-8 bg-gradient-to-r from-green-600 to-emerald-600 hover:from-green-700 hover:to-emerald-700 text-white font-semibold rounded-xl shadow-lg hover:shadow-xl transition-all duration-300 transform hover:scale-105"
              >
                <Download className="h-5 w-5 mr-3 group-hover:scale-110 transition-transform duration-300" />
                Export Pivot CSV
              </Button>
            </div>
          </div>
        </div>

        {/* Filters */}
        <Card className="bg-white/80 backdrop-blur-sm border border-white/20 shadow-lg rounded-2xl mb-8">
          <CardHeader className="pb-4">
            <CardTitle className="flex items-center gap-3 text-xl font-bold text-slate-800">
              <div className="bg-blue-100 rounded-full w-12 h-12 flex items-center justify-center">
                <Calendar className="h-6 w-6 text-blue-600" />
              </div>
              Report Filters
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            <div className="flex flex-wrap gap-2 mb-6">
              {[3, 6, 9, 12].map((months) => (
                <Button
                  key={months}
                  type="button"
                  size="sm"
                  variant={periodMonths === months ? 'default' : 'outline'}
                  onClick={() => applyPeriodPreset(months)}
                >
                  {months} months
                </Button>
              ))}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
              <div className="space-y-3">
                <label className="block text-base font-semibold text-slate-700">Start Date</label>
                <Input
                  type="date"
                  value={startDate}
                  onChange={(e) => { setPeriodMonths(null); setStartDate(e.target.value); }}
                  className="h-12 text-base bg-white/90 border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all duration-200"
                />
              </div>

              <div className="space-y-3">
                <label className="block text-base font-semibold text-slate-700">End Date</label>
                <Input
                  type="date"
                  value={endDate}
                  onChange={(e) => { setPeriodMonths(null); setEndDate(e.target.value); }}
                  className="h-12 text-base bg-white/90 border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all duration-200"
                />
              </div>

              {user.role === 'superuser' && (
                <div className="space-y-3">
                  <label className="block text-base font-semibold text-slate-700">Agency</label>
                  <Select value={selectedAgency} onValueChange={setSelectedAgency}>
                    <SelectTrigger className="h-12 text-base bg-white/90 border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all duration-200">
                      <SelectValue placeholder="Select Agency" />
                    </SelectTrigger>
                    <SelectContent className="rounded-xl border border-slate-200 shadow-xl">
                      {agencies.map(agency => (
                        <SelectItem key={agency.id} value={agency.id} className="rounded-lg">
                          {agency.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              <div className="flex items-end">
                <Button 
                  onClick={fetchReportData} 
                  disabled={loading || !selectedAgency} 
                  className="group w-full h-12 bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-700 hover:to-purple-700 text-white font-semibold rounded-xl shadow-lg hover:shadow-xl transition-all duration-300 transform hover:scale-105"
                >
                  <span className="group-hover:scale-105 transition-transform duration-200">
                    {loading ? 'Loading...' : 'Generate Report'}
                  </span>
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Metrics Cards */}
        {selectedAgency && (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 mb-8">
              {metricCards.map((metric, index) => {
                const Icon = metric.icon;
                return (
                  <Card key={index} className="group bg-white/80 backdrop-blur-sm border border-white/20 shadow-lg hover:shadow-xl rounded-2xl transition-all duration-300 transform hover:scale-105">
                    <CardContent className="p-6">
                      <div className="flex items-center justify-between">
                        <div className="flex-1">
                          <p className="text-sm font-semibold text-slate-600 mb-2">{metric.title}</p>
                          <p className="text-3xl font-bold text-slate-800 mb-2">{metric.value}</p>
                          <p className="text-sm text-slate-500">{metric.subtitle}</p>
                        </div>
                        <div className={`p-4 rounded-2xl ${metric.bgColor} group-hover:scale-110 transition-transform duration-300`}>
                          <Icon className={`h-8 w-8 ${metric.color}`} />
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-6 mb-8">
              {summaryCards.map((metric, index) => {
                const Icon = metric.icon;
                return (
                  <Card key={index} className="group bg-white/80 backdrop-blur-sm border border-white/20 shadow-lg hover:shadow-xl rounded-2xl transition-all duration-300 transform hover:scale-105">
                    <CardContent className="p-6">
                      <div className="flex items-center justify-between">
                        <div className="flex-1">
                          <p className="text-sm font-semibold text-slate-600 mb-2">{metric.title}</p>
                          <p className="text-3xl font-bold text-slate-800 mb-2">{metric.value}</p>
                          <p className="text-sm text-slate-500">{metric.subtitle}</p>
                        </div>
                        <div className={`p-4 rounded-2xl ${metric.bgColor} group-hover:scale-110 transition-transform duration-300`}>
                          <Icon className={`h-8 w-8 ${metric.color}`} />
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>

            {/* Additional Insights */}
            <Card className="bg-white/80 backdrop-blur-sm border border-white/20 shadow-lg rounded-2xl">
              <CardHeader className="pb-4">
                <CardTitle className="flex items-center gap-3 text-xl font-bold text-slate-800">
                  <div className="bg-purple-100 rounded-full w-12 h-12 flex items-center justify-center">
                    <TrendingUp className="h-6 w-6 text-purple-600" />
                  </div>
                  Key Insights
                </CardTitle>
              </CardHeader>
              <CardContent className="pt-0">
                <div className="space-y-6">
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between p-6 bg-gradient-to-r from-blue-50 to-blue-100 rounded-2xl border border-blue-200">
                    <div className="flex items-center gap-4 mb-4 lg:mb-0">
                      <div className="bg-blue-100 rounded-full w-12 h-12 flex items-center justify-center">
                        <Users className="h-6 w-6 text-blue-600" />
                      </div>
                      <div>
                        <h4 className="font-semibold text-blue-900 text-lg">Customer Acquisition</h4>
                        <p className="text-blue-700 font-medium">
                          {metrics.customersOnboarded} new customers acquired in the selected period
                        </p>
                      </div>
                    </div>
                    <Badge className={`px-4 py-2 rounded-full font-medium ${
                      metrics.customersOnboarded > 0 
                        ? 'bg-gradient-to-r from-green-500 to-emerald-500 text-white' 
                        : 'bg-gradient-to-r from-amber-500 to-orange-500 text-white'
                    }`}>
                      {metrics.customersOnboarded > 0 ? 'Active' : 'Low'}
                    </Badge>
                  </div>

                  <div className="flex flex-col lg:flex-row lg:items-center justify-between p-6 bg-gradient-to-r from-green-50 to-green-100 rounded-2xl border border-green-200">
                    <div className="flex items-center gap-4 mb-4 lg:mb-0">
                      <div className="bg-green-100 rounded-full w-12 h-12 flex items-center justify-center">
                        <Percent className="h-6 w-6 text-green-600" />
                      </div>
                      <div>
                        <h4 className="font-semibold text-green-900 text-lg">Sales Performance</h4>
                        <p className="text-green-700 font-medium">
                          {metrics.salesConversionRate}% of customers have made purchases
                        </p>
                      </div>
                    </div>
                    <Badge className={`px-4 py-2 rounded-full font-medium ${
                      metrics.salesConversionRate >= 20 ? 'bg-gradient-to-r from-green-500 to-emerald-500 text-white' : 
                      metrics.salesConversionRate >= 10 ? 'bg-gradient-to-r from-blue-500 to-cyan-500 text-white' : 
                      'bg-gradient-to-r from-red-500 to-rose-500 text-white'
                    }`}>
                      {metrics.salesConversionRate >= 20 ? 'Excellent' : 
                       metrics.salesConversionRate >= 10 ? 'Good' : 'Needs Improvement'}
                    </Badge>
                  </div>

                  <div className="flex flex-col lg:flex-row lg:items-center justify-between p-6 bg-gradient-to-r from-red-50 to-red-100 rounded-2xl border border-red-200">
                    <div className="flex items-center gap-4 mb-4 lg:mb-0">
                      <div className="bg-red-100 rounded-full w-12 h-12 flex items-center justify-center">
                        <AlertTriangle className="h-6 w-6 text-red-600" />
                      </div>
                      <div>
                        <h4 className="font-semibold text-red-900 text-lg">Visit Efficiency</h4>
                        <p className="text-red-700 font-medium">
                          {metrics.nonProductiveVisits} non-productive visits recorded
                        </p>
                      </div>
                    </div>
                    <Badge className={`px-4 py-2 rounded-full font-medium ${
                      metrics.nonProductiveVisits === 0 ? 'bg-gradient-to-r from-green-500 to-emerald-500 text-white' :
                      metrics.nonProductiveVisits <= 5 ? 'bg-gradient-to-r from-blue-500 to-cyan-500 text-white' : 
                      'bg-gradient-to-r from-red-500 to-rose-500 text-white'
                    }`}>
                      {metrics.nonProductiveVisits === 0 ? 'Perfect' :
                       metrics.nonProductiveVisits <= 5 ? 'Good' : 'High'}
                    </Badge>
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card className="bg-white/80 backdrop-blur-sm border border-white/20 shadow-lg rounded-2xl">
              <CardHeader className="pb-4">
                <CardTitle className="flex items-center gap-3 text-xl font-bold text-slate-800">
                  <div className="bg-indigo-100 rounded-full w-12 h-12 flex items-center justify-center">
                    <Calendar className="h-6 w-6 text-indigo-600" />
                  </div>
                  Daily Summary (Expandable)
                </CardTitle>
              </CardHeader>
              <CardContent className="pt-0">
                {loading ? (
                  <p className="text-slate-500">Loading daily summary...</p>
                ) : dailySummaries.length === 0 ? (
                  <p className="text-slate-500">No daily activity found for the selected range.</p>
                ) : (
                  <Accordion type="multiple" className="w-full">
                    {dailySummaries.map((day) => (
                      <AccordionItem key={day.date} value={day.date} className="border-slate-200">
                        <AccordionTrigger className="text-left">
                          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between w-full gap-3">
                            <div>
                              <p className="text-base font-semibold text-slate-800">{formatDateLabel(day.date)}</p>
                              <p className="text-xs text-slate-500">{day.date}</p>
                            </div>
                            <div className="flex flex-wrap gap-2">
                              <Badge className="bg-blue-100 text-blue-700 border border-blue-200">
                                Customers {day.customersOnboardedDetails.length}
                              </Badge>
                              <Badge className="bg-rose-100 text-rose-700 border border-rose-200">
                                Non-Productive {day.nonProductiveDetails.length}
                              </Badge>
                              <Badge className="bg-indigo-100 text-indigo-700 border border-indigo-200">
                                KM {day.totalKm.toLocaleString()}
                              </Badge>
                              <Badge className="bg-orange-100 text-orange-700 border border-orange-200">
                                {formatCurrency(day.totalExpenses)}
                              </Badge>
                              <Badge className="bg-emerald-100 text-emerald-700 border border-emerald-200">
                                {formatCurrency(day.totalSales)}
                              </Badge>
                              <Badge className="bg-teal-100 text-teal-700 border border-teal-200">
                                Invoices {formatCurrency(day.internalInvoiceValue)}
                              </Badge>
                              {day.collectionTotal > 0 && (
                                <Badge className="bg-violet-100 text-violet-700 border border-violet-200">
                                  Collections {formatCurrency(day.collectionTotal)}
                                </Badge>
                              )}
                            </div>
                          </div>
                        </AccordionTrigger>
                        <AccordionContent className="space-y-6">
                          <div>
                            <h4 className="text-sm font-semibold text-slate-700 mb-2">Customers Onboarded</h4>
                            {day.customersOnboardedDetails.length === 0 ? (
                              <p className="text-sm text-slate-500">No customers onboarded for this day.</p>
                            ) : (
                              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                                <table className="min-w-full text-sm">
                                  <thead className="bg-slate-50 text-slate-600">
                                    <tr>
                                      <th className="px-3 py-2 text-left font-medium">Customer</th>
                                      <th className="px-3 py-2 text-left font-medium">Created By</th>
                                      <th className="px-3 py-2 text-left font-medium">Created At</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {day.customersOnboardedDetails.map((detail) => (
                                      <tr key={detail.id} className="border-t">
                                        <td className="px-3 py-2 text-slate-700">{detail.name}</td>
                                        <td className="px-3 py-2 text-slate-600">{detail.createdByName}</td>
                                        <td className="px-3 py-2 text-slate-500">
                                          {detail.createdAt ? new Date(detail.createdAt).toLocaleString() : '-'}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </div>

                          <div>
                            <h4 className="text-sm font-semibold text-slate-700 mb-2">Non-Productive Visits</h4>
                            {day.nonProductiveDetails.length === 0 ? (
                              <p className="text-sm text-slate-500">No non-productive visits for this day.</p>
                            ) : (
                              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                                <table className="min-w-full text-sm">
                                  <thead className="bg-slate-50 text-slate-600">
                                    <tr>
                                      <th className="px-3 py-2 text-left font-medium">Customer</th>
                                      <th className="px-3 py-2 text-left font-medium">Reason</th>
                                      <th className="px-3 py-2 text-left font-medium">User</th>
                                      <th className="px-3 py-2 text-left font-medium">Time</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {day.nonProductiveDetails.map((detail) => (
                                      <tr key={detail.id} className="border-t">
                                        <td className="px-3 py-2 text-slate-700">
                                          {detail.customerName || detail.potentialCustomer || '-'}
                                        </td>
                                        <td className="px-3 py-2 text-slate-600">{detail.reason}</td>
                                        <td className="px-3 py-2 text-slate-600">{detail.userName}</td>
                                        <td className="px-3 py-2 text-slate-500">
                                          {new Date(detail.createdAt).toLocaleString()}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </div>

                          <div>
                            <h4 className="text-sm font-semibold text-slate-700 mb-2">Odometer Details</h4>
                            {day.odometerDetails.length === 0 ? (
                              <p className="text-sm text-slate-500">No odometer entries for this day.</p>
                            ) : (
                              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                                <table className="min-w-full text-sm">
                                  <thead className="bg-slate-50 text-slate-600">
                                    <tr>
                                      <th className="px-3 py-2 text-left font-medium">User</th>
                                      <th className="px-3 py-2 text-left font-medium">Clock In</th>
                                      <th className="px-3 py-2 text-left font-medium">Clock Out</th>
                                      <th className="px-3 py-2 text-left font-medium">Total KM</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {day.odometerDetails.map((detail) => (
                                      <tr key={detail.timeTrackingId} className="border-t">
                                        <td className="px-3 py-2 text-slate-700">{detail.userName}</td>
                                        <td className="px-3 py-2 text-slate-600">
                                          {detail.clockInKm !== null ? detail.clockInKm.toLocaleString() : '-'}
                                        </td>
                                        <td className="px-3 py-2 text-slate-600">
                                          {detail.clockOutKm !== null ? detail.clockOutKm.toLocaleString() : '-'}
                                        </td>
                                        <td className="px-3 py-2 text-slate-700 font-semibold">
                                          {detail.totalKm.toLocaleString()}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </div>

                          <div>
                            <h4 className="text-sm font-semibold text-slate-700 mb-2">Other Expenses</h4>
                            {day.expenseDetails.length === 0 ? (
                              <p className="text-sm text-slate-500">No expenses recorded for this day.</p>
                            ) : (
                              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                                <table className="min-w-full text-sm">
                                  <thead className="bg-slate-50 text-slate-600">
                                    <tr>
                                      <th className="px-3 py-2 text-left font-medium">Category</th>
                                      <th className="px-3 py-2 text-left font-medium">Amount</th>
                                      <th className="px-3 py-2 text-left font-medium">User</th>
                                      <th className="px-3 py-2 text-left font-medium">Notes</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {day.expenseDetails.map((detail) => (
                                      <tr key={detail.id} className="border-t">
                                        <td className="px-3 py-2 text-slate-700">{detail.category}</td>
                                        <td className="px-3 py-2 text-slate-700 font-semibold">
                                          {formatCurrency(detail.amount)}
                                        </td>
                                        <td className="px-3 py-2 text-slate-600">{detail.userName}</td>
                                        <td className="px-3 py-2 text-slate-500">{detail.notes || '-'}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </div>

                          <div>
                            <h4 className="text-sm font-semibold text-slate-700 mb-2">Sales Orders</h4>
                            {day.salesOrderDetails.length === 0 ? (
                              <p className="text-sm text-slate-500">No sales orders recorded for this day.</p>
                            ) : (
                              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                                <table className="min-w-full text-sm">
                                  <thead className="bg-slate-50 text-slate-600">
                                    <tr>
                                      <th className="px-3 py-2 text-left font-medium">Customer</th>
                                      <th className="px-3 py-2 text-left font-medium">Order #</th>
                                      <th className="px-3 py-2 text-left font-medium">Status</th>
                                      <th className="px-3 py-2 text-left font-medium">Total</th>
                                      <th className="px-3 py-2 text-left font-medium">Created By</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {day.salesOrderDetails.map((detail) => (
                                      <tr key={detail.id} className="border-t">
                                        <td className="px-3 py-2 text-slate-700">{detail.customerName}</td>
                                        <td className="px-3 py-2 text-slate-600">{detail.orderNumber || '-'}</td>
                                        <td className="px-3 py-2 text-slate-600">{detail.status || '-'}</td>
                                        <td className="px-3 py-2 text-slate-700 font-semibold">
                                          {formatCurrency(detail.total)}
                                        </td>
                                        <td className="px-3 py-2 text-slate-600">{detail.createdByName}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </div>

                          <div>
                            <h4 className="text-sm font-semibold text-slate-700 mb-2">Internal Invoices</h4>
                            {day.internalInvoiceDetails.length === 0 ? (
                              <p className="text-sm text-slate-500">No internal invoices recorded for this day.</p>
                            ) : (
                              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                                <table className="min-w-full text-sm">
                                  <thead className="bg-slate-50 text-slate-600">
                                    <tr>
                                      <th className="px-3 py-2 text-left font-medium">Customer</th>
                                      <th className="px-3 py-2 text-left font-medium">Invoice #</th>
                                      <th className="px-3 py-2 text-left font-medium">Total</th>
                                      <th className="px-3 py-2 text-left font-medium">Created By</th>
                                      <th className="px-3 py-2 text-left font-medium">Created At</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {day.internalInvoiceDetails.map((detail) => (
                                      <tr key={detail.id} className="border-t">
                                        <td className="px-3 py-2 text-slate-700">{detail.customerName}</td>
                                        <td className="px-3 py-2 text-slate-600 font-mono text-xs">{detail.invoiceNumber}</td>
                                        <td className="px-3 py-2 text-slate-700 font-semibold">
                                          {formatCurrency(detail.total)}
                                        </td>
                                        <td className="px-3 py-2 text-slate-600">{detail.createdByName}</td>
                                        <td className="px-3 py-2 text-slate-500">
                                          {new Date(detail.createdAt).toLocaleString()}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </div>

                          <div>
                            <h4 className="text-sm font-semibold text-slate-700 mb-2 flex items-center gap-1">
                              <DollarSign className="h-4 w-4 text-violet-600" />
                              Collections
                            </h4>
                            {day.collectionDetails.length === 0 ? (
                              <p className="text-sm text-slate-500">No collections recorded for this day.</p>
                            ) : (
                              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                                <table className="min-w-full text-sm">
                                  <thead className="bg-slate-50 text-slate-600">
                                    <tr>
                                      <th className="px-3 py-2 text-left font-medium">Customer</th>
                                      <th className="px-3 py-2 text-left font-medium">Total</th>
                                      <th className="px-3 py-2 text-left font-medium">Method</th>
                                      <th className="px-3 py-2 text-left font-medium">Cash</th>
                                      <th className="px-3 py-2 text-left font-medium">Cheque</th>
                                      <th className="px-3 py-2 text-left font-medium">Collected By</th>
                                      <th className="px-3 py-2 text-left font-medium">Notes</th>
                                      <th className="px-3 py-2 text-left font-medium">GPS</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {day.collectionDetails.map((col) => (
                                      <tr key={col.id} className="border-t">
                                        <td className="px-3 py-2 text-slate-700 font-medium">{col.customerName || '-'}</td>
                                        <td className="px-3 py-2 text-violet-700 font-semibold">{formatCurrency(col.totalAmount)}</td>
                                        <td className="px-3 py-2">
                                          <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-violet-100 text-violet-700 capitalize">
                                            {col.paymentMethod || '-'}
                                          </span>
                                        </td>
                                        <td className="px-3 py-2 text-slate-600">{col.cashAmount > 0 ? formatCurrency(col.cashAmount) : '-'}</td>
                                        <td className="px-3 py-2 text-slate-600">{col.chequeAmount > 0 ? formatCurrency(col.chequeAmount) : '-'}</td>
                                        <td className="px-3 py-2 text-slate-600">{col.createdByName}</td>
                                        <td className="px-3 py-2 text-slate-500 max-w-[160px] truncate">{col.notes || '-'}</td>
                                        <td className="px-3 py-2 text-slate-500 text-xs">
                                          {col.lat && col.lng ? `${col.lat.toFixed(4)}, ${col.lng.toFixed(4)}` : '-'}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </div>

                          <div>
                            <div className="flex items-center justify-between mb-2">
                              <h4 className="text-sm font-semibold text-slate-700 flex items-center gap-1">
                                <Truck className="h-4 w-4 text-green-600" />
                                Delivered Shops
                              </h4>
                              {day.gpsPoints.length > 0 && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => openMapForDay(day.gpsPoints)}
                                  className="text-xs h-7 gap-1"
                                >
                                  <MapIcon className="h-3 w-3" />
                                  Open Map ({day.gpsPoints.length} pins)
                                </Button>
                              )}
                            </div>
                            {day.deliveryDetails.length === 0 ? (
                              <p className="text-sm text-slate-500">No deliveries recorded for this day.</p>
                            ) : (
                              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                                <table className="min-w-full text-sm">
                                  <thead className="bg-slate-50 text-slate-600">
                                    <tr>
                                      <th className="px-3 py-2 text-left font-medium">Customer</th>
                                      <th className="px-3 py-2 text-left font-medium">Status</th>
                                      <th className="px-3 py-2 text-left font-medium">Received By</th>
                                      <th className="px-3 py-2 text-left font-medium">Notes</th>
                                      <th className="px-3 py-2 text-left font-medium">Delivered At</th>
                                      <th className="px-3 py-2 text-left font-medium">GPS</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {day.deliveryDetails.map((detail) => (
                                      <tr key={detail.id} className="border-t">
                                        <td className="px-3 py-2 text-slate-700 font-medium">{detail.customerName || '-'}</td>
                                        <td className="px-3 py-2">
                                          <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                                            detail.status === 'delivered' ? 'bg-green-100 text-green-700' : 'bg-slate-100 text-slate-600'
                                          }`}>{detail.status || '-'}</span>
                                        </td>
                                        <td className="px-3 py-2 text-slate-600">{detail.receivedByName || '-'}</td>
                                        <td className="px-3 py-2 text-slate-500 max-w-[200px] truncate">{detail.deliveryNotes || '-'}</td>
                                        <td className="px-3 py-2 text-slate-500">
                                          {detail.deliveredAt ? new Date(detail.deliveredAt).toLocaleString('en-LK', { timeZone: 'Asia/Colombo' }) : '-'}
                                        </td>
                                        <td className="px-3 py-2 text-slate-500 text-xs">
                                          {detail.lat && detail.lng ? `${detail.lat.toFixed(4)}, ${detail.lng.toFixed(4)}` : '-'}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </div>
                        </AccordionContent>
                      </AccordionItem>
                    ))}
                  </Accordion>
                )}
              </CardContent>
            </Card>
        </>
      )}

        {!selectedAgency && user.role === 'superuser' && (
          <Card className="bg-white/70 backdrop-blur-sm rounded-2xl shadow-lg border border-white/20">
            <CardContent className="p-12 text-center">
              <div className="bg-gradient-to-br from-blue-100 to-purple-100 rounded-full w-24 h-24 flex items-center justify-center mx-auto mb-6">
                <Calendar className="h-12 w-12 text-blue-600" />
              </div>
              <h3 className="text-2xl font-bold text-slate-800 mb-3">Select an Agency</h3>
              <p className="text-slate-600 text-lg">
                Please select an agency from the filters above to view the report data.
              </p>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
};

export default EnhancedReports;
