import { useState, useEffect, useCallback } from 'react';
import { sendSMS, SmsTemplates } from '@/services/sms.service';
import { User } from '@/types/auth';
import { Customer } from '@/types/customer';
import { useAgencies } from '@/hooks/useAgency';
import { useAccess } from '@/hooks/useAccess';
import { Button } from '@/components/ui/button';
import VatRegistrationDialog from '@/components/customers/VatRegistrationDialog';
import { loadRegisteredCustomerIds } from '@/services/vat.service';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Plus, Search, MapPin, Phone, Building, AlertTriangle, Eye, Filter, Image as ImageIcon, Send, Receipt } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import CustomerForm from './CustomerForm';
import CustomerInvoiceDetails from './CustomerInvoiceDetails';
import { uploadCustomerPhoto, base64ToBlob } from '@/utils/storage';
import ImageModal from '@/components/ui/image-modal';
import { generateAndUploadPriceListPdf } from '@/services/invoice-pdf.service';
import { getAgencyPriceType, getProductPriceForAgency, getPriceTypeLabel } from '@/utils/agencyPricing';
import { getExcludedProductIdsForAgency } from '@/utils/productVisibility';
import { fetchAllSupabaseRows } from '@/utils/supabasePagination';
import { thumbnailUrl } from '@/utils/imageUrl';

const CUSTOMER_CACHE_TTL = 2 * 60 * 1000;
/** Cards drawn at a time in the flat list. */
const PAGE_SIZE = 60;
/** Cards drawn per agency before its "show all" button, in the grouped list. */
const GROUP_PREVIEW = 12;
const _customerCache: Record<string, { customers: Customer[]; expiry: number }> = {};

interface CustomerManagementProps {
  user: User;
}

const DuplicatePreventionCustomerManagement = ({ user }: CustomerManagementProps) => {
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedAgencyFilter, setSelectedAgencyFilter] = useState<string>('all');
  // Progressive rendering: drawing thousands of cards (and starting their
  // photo downloads) at once is what made this screen freeze on phones.
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [expandedAgencies, setExpandedAgencies] = useState<Set<string>>(new Set());
  const [showForm, setShowForm] = useState(false);
  const [editingCustomer, setEditingCustomer] = useState<Customer | null>(null);
  const [vatCustomer, setVatCustomer] = useState<Customer | null>(null);
  // customer id -> whether their VAT registration is currently active
  const [vatRegistered, setVatRegistered] = useState<Map<string, boolean>>(new Map());

  const refreshVatRegistrations = useCallback(async () => {
    try {
      setVatRegistered(await loadRegisteredCustomerIds());
    } catch (error) {
      // Not being able to read these must not stop the customer list loading.
      console.error('Error loading VAT registrations:', error);
    }
  }, []);

  useEffect(() => {
    void refreshVatRegistrations();
  }, [refreshVatRegistrations]);
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [loading, setLoading] = useState(true);
  const [duplicateCheck, setDuplicateCheck] = useState<string>('');
  const [imageModalOpen, setImageModalOpen] = useState(false);
  const [selectedImage, setSelectedImage] = useState<{ url: string; title: string } | null>(null);
  const [sendingPriceListId, setSendingPriceListId] = useState<string | null>(null);
  const { agencies } = useAgencies(); // Fetch all agencies for name lookup
  const access = useAccess(user);
  const { toast } = useToast();

  /**
   * Head office and anyone allocated several agencies — an area manager or a
   * sales manager — see customers grouped under the agency they belong to.
   * Mixing several agencies into one flat list makes it impossible to tell
   * whose customer is whose, and a customer added from that list could land
   * in the wrong agency.
   */
  const worksAcrossAgencies = access.worksAcrossAgencies;

  // The agencies this user may choose between. Head office may choose any;
  // anyone else only the ones allocated to them.
  const selectableAgencies = access.isSuperuser
    ? agencies
    : agencies.filter(agency => access.agencyIds.includes(agency.id));

  /**
   * Which agency a new customer belongs to. Somebody who works in several
   * agencies has to have picked one in the filter first: their own profile
   * agency is not the answer, since an area manager's profile agency need not
   * be among the ones allocated to them. Returning nothing here is what makes
   * the callers ask them to choose.
   */
  const agencyForNewCustomer = (): string | undefined => {
    if (worksAcrossAgencies) {
      return selectedAgencyFilter !== 'all' ? selectedAgencyFilter : undefined;
    }
    return user.agencyId;
  };

  // Helper function to get agency name by ID
  const getAgencyName = (agencyId: string) => {
    const agency = agencies.find(a => a.id === agencyId);
    return agency?.name || agencyId;
  };

  // Handle image click to open modal
  const handleImageClick = (imageUrl: string, customerName: string) => {
    setSelectedImage({ url: imageUrl, title: `${customerName} - Storefront Photo` });
    setImageModalOpen(true);
  };

  // Close image modal
  const closeImageModal = () => {
    setImageModalOpen(false);
    setSelectedImage(null);
  };

  /**
   * The agencies whose customers this screen loads. Empty means every agency,
   * which only head office gets. For anyone else this is their allocation —
   * which for an area or sales manager is several agencies, not the one on
   * their own profile, so filtering on the profile agency alone would hide
   * most of the customers they are meant to be looking after.
   */
  const scopeAgencyIds = access.isSuperuser ? [] : access.agencyIds;
  const scopeKey = scopeAgencyIds.join(',');

  // Load customers from database on component mount. Held until the access
  // rules have loaded, so the first query already knows the right agencies.
  useEffect(() => {
    if (access.loading) return;
    loadCustomers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, access.loading, scopeKey]);

  const getCacheKey = () => `${user.id}:${scopeKey}`;

  const invalidateCustomerCache = () => { delete _customerCache[getCacheKey()]; };

  const loadCustomers = async () => {
    const cacheKey = getCacheKey();
    const cached = _customerCache[cacheKey];
    if (cached && Date.now() < cached.expiry) {
      setCustomers(cached.customers);
      setLoading(false);
      return;
    }

    try {
      setLoading(true);
      console.time('[Customers] load');

      // Paged, because PostgREST caps an unpaginated select at 1000 rows — a
      // superuser sees every agency's customers, which is well past that, so
      // the tail was silently missing from the list.
      const buildQuery = () => {
        let query = supabase
          .from('customers')
          // Not `*`: the signature is an inline image of ~10 KB per customer
          // and nothing in the list shows it — across 2,600 customers that was
          // 12 MB on every open. It is fetched on its own when editing.
          .select('id, name, phone, secondary_phone, address, storefront_photo, latitude, longitude, agency_id, created_at, created_by, assigned_to, shop_owner_name, shop_owner_birthday')
          .order('created_at', { ascending: false })
          // Unique tiebreaker: paging a non-unique sort can skip or repeat rows.
          .order('id');

        if (!access.isSuperuser && scopeAgencyIds.length > 0) {
          query = scopeAgencyIds.length === 1
            ? query.eq('agency_id', scopeAgencyIds[0])
            : query.in('agency_id', scopeAgencyIds);
        }

        return query;
      };

      const data = await fetchAllSupabaseRows<any>(buildQuery);

      const transformedCustomers: Customer[] = (data || []).map(customer => ({
        id: customer.id,
        name: customer.name,
        phone: customer.phone,
        secondaryPhone: customer.secondary_phone || undefined,
        address: customer.address,
        storefrontPhoto: customer.storefront_photo || undefined,
        gpsCoordinates: {
          latitude: customer.latitude || 0,
          longitude: customer.longitude || 0
        },
        agencyId: customer.agency_id,
        createdAt: new Date(customer.created_at),
        createdBy: customer.created_by || '',
        assignedTo: customer.assigned_to || undefined,
        shopOwnerName: customer.shop_owner_name || undefined,
        shopOwnerBirthday: customer.shop_owner_birthday || undefined,
      }));

      setCustomers(transformedCustomers);
      console.timeEnd('[Customers] load');
      _customerCache[cacheKey] = { customers: transformedCustomers, expiry: Date.now() + CUSTOMER_CACHE_TTL };
    } catch (error) {
      console.error('Error loading customers:', error);
      toast({
        title: "Error",
        description: "Failed to load customers. Please try again.",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  // Filter by the search box and, for a multi-agency user, the chosen agency.
  const filteredCustomers = customers.filter(customer => {
    const matchesSearch = customer.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
                         customer.phone.includes(searchTerm);
    
    const matchesAgency = selectedAgencyFilter === 'all' || customer.agencyId === selectedAgencyFilter;
    
    return matchesSearch && matchesAgency;
  });

  // A new search or agency starts again from the top of the list.
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
    setExpandedAgencies(new Set());
  }, [searchTerm, selectedAgencyFilter]);

  /**
   * The same customers, gathered under their agency and ordered by agency
   * name. An agency with no customers left after the search is dropped rather
   * than shown as an empty heading.
   */
  const customersByAgency = (() => {
    const groups = new Map<string, Customer[]>();
    filteredCustomers.forEach(customer => {
      const list = groups.get(customer.agencyId);
      if (list) list.push(customer); else groups.set(customer.agencyId, [customer]);
    });
    return Array.from(groups.entries())
      .map(([agencyId, list]) => ({ agencyId, agencyName: getAgencyName(agencyId), customers: list }))
      .sort((a, b) => a.agencyName.localeCompare(b.agencyName));
  })();

  const checkForDuplicates = async (phone: string, agencyId: string, excludeId?: string) => {
    try {
      let query = supabase
        .from('customers')
        .select('id, name, phone')
        .eq('phone', phone)
        .eq('agency_id', agencyId);

      if (excludeId) {
        query = query.neq('id', excludeId);
      }

      const { data, error } = await query;

      if (error) {
        console.error('Error checking for duplicates:', error);
        return false;
      }

      return data && data.length > 0;
    } catch (error) {
      console.error('Error checking for duplicates:', error);
      return false;
    }
  };

  const handleAddCustomer = async (customerData: Omit<Customer, 'id' | 'createdAt' | 'createdBy'>) => {
    try {
      console.log('🆕 UPDATED CODE: Adding customer:', customerData);
      console.log('🖼️ Photo data:', customerData.storefrontPhoto?.substring(0, 50));
      
      // A manager now picks the agency in the form itself; it must be one of
      // the agencies they are allowed to work in.
      const agencyId = worksAcrossAgencies
        ? (selectableAgencies.some(a => a.id === customerData.agencyId) ? customerData.agencyId : undefined)
        : agencyForNewCustomer();

      if (!agencyId) {
        toast({
          title: "Agency required",
          description: "Choose which agency this customer belongs to.",
          variant: "destructive",
        });
        return;
      }
      
      // Check for duplicates before adding
      const isDuplicate = await checkForDuplicates(customerData.phone, agencyId);
      
      if (isDuplicate) {
        toast({
          title: "Duplicate Customer",
          description: "A customer with this phone number already exists in your agency.",
          variant: "destructive",
        });
        return;
      }

      // Handle photo upload to storage if it's base64
      let storefrontPhotoUrl = customerData.storefrontPhoto;
      
      if (customerData.storefrontPhoto && customerData.storefrontPhoto.startsWith('data:image/')) {
        console.log('Detected base64 photo, uploading to storage...');
        
        const photoBlob = base64ToBlob(customerData.storefrontPhoto, 'image/jpeg');
        console.log('Blob created:', photoBlob.size, 'bytes');
        
        const uploadResult = await uploadCustomerPhoto(photoBlob);
        console.log('Upload result:', uploadResult);
        
        if (uploadResult.success && uploadResult.url) {
          storefrontPhotoUrl = uploadResult.url;
          console.log('Photo uploaded successfully:', uploadResult.url);
          toast({
            title: "Photo Uploaded",
            description: "Customer photo uploaded to storage successfully!",
          });
        } else {
          console.error('Photo upload failed:', uploadResult.error);
          toast({
            title: "Upload Warning", 
            description: `Photo upload failed: ${uploadResult.error || 'Unknown error'}. Saving with base64 fallback.`,
            variant: "destructive",
          });
        }
      }

      const { data, error } = await supabase
        .from('customers')
        .insert([{
          name: customerData.name,
          phone: customerData.phone,
          secondary_phone: customerData.secondaryPhone || null,
          address: customerData.address,
          storefront_photo: storefrontPhotoUrl,
          signature: customerData.signature,
          latitude: customerData.gpsCoordinates.latitude,
          longitude: customerData.gpsCoordinates.longitude,
          shop_owner_name: customerData.shopOwnerName || null,
          shop_owner_birthday: customerData.shopOwnerBirthday || null,
          agency_id: agencyId,
          // Who typed it in, and the rep it belongs to. A rep adding their own
          // customer is both; a manager picks the rep in the form.
          created_by: user.id,
          assigned_to: customerData.assignedTo || (worksAcrossAgencies ? null : user.id),
        }])
        .select()
        .single();

      if (error) {
        console.error('Error adding customer:', error);
        
        // Check if it's a unique constraint violation
        if (error.code === '23505' && error.message.includes('unique_customer_phone_per_agency')) {
          toast({
            title: "Duplicate Customer",
            description: "A customer with this phone number already exists in your agency.",
            variant: "destructive",
          });
        } else {
          toast({
            title: "Error",
            description: `Failed to add customer: ${error.message}`,
            variant: "destructive",
          });
        }
        return;
      }

      console.log('Customer added successfully:', data);
      toast({
        title: "Success",
        description: "Customer added successfully!",
      });

      sendSMS(customerData.phone, SmsTemplates.customerWelcome(customerData.name));
      invalidateCustomerCache();
      await loadCustomers();
      setShowForm(false);
    } catch (error) {
      console.error('Error adding customer:', error);
      toast({
        title: "Error",
        description: "Failed to add customer. Please try again.",
        variant: "destructive",
      });
    }
  };

  const handleUpdateCustomer = async (customerData: Omit<Customer, 'id' | 'createdAt' | 'createdBy'>) => {
    if (!editingCustomer) return;

    try {
      console.log('🔄 UPDATED CODE: Updating customer:', editingCustomer.id, customerData);
      console.log('🖼️ Photo data:', customerData.storefrontPhoto?.substring(0, 50));
      
      // Check for duplicates before updating (excluding current customer)
      const isDuplicate = await checkForDuplicates(
        customerData.phone, 
        editingCustomer.agencyId, 
        editingCustomer.id
      );
      
      if (isDuplicate) {
        toast({
          title: "Duplicate Customer",
          description: "Another customer with this phone number already exists in your agency.",
          variant: "destructive",
        });
        return;
      }

      // Handle photo upload to storage if it's base64
      let storefrontPhotoUrl = customerData.storefrontPhoto;
      
      if (customerData.storefrontPhoto && customerData.storefrontPhoto.startsWith('data:image/')) {
        console.log('Detected base64 photo, uploading to storage...');
        
        const photoBlob = base64ToBlob(customerData.storefrontPhoto, 'image/jpeg');
        console.log('Blob created:', photoBlob.size, 'bytes');
        
        const uploadResult = await uploadCustomerPhoto(photoBlob, editingCustomer.id);
        console.log('Upload result:', uploadResult);
        
        if (uploadResult.success && uploadResult.url) {
          storefrontPhotoUrl = uploadResult.url;
          console.log('Photo uploaded successfully:', uploadResult.url);
          toast({
            title: "Photo Uploaded",
            description: "Customer photo uploaded to storage successfully!",
          });
        } else {
          console.error('Photo upload failed:', uploadResult.error);
          toast({
            title: "Upload Warning", 
            description: `Photo upload failed: ${uploadResult.error || 'Unknown error'}. Saving with base64 fallback.`,
            variant: "destructive",
          });
        }
      }

      const { error } = await supabase
        .from('customers')
        .update({
          name: customerData.name,
          phone: customerData.phone,
          secondary_phone: customerData.secondaryPhone || null,
          address: customerData.address,
          storefront_photo: storefrontPhotoUrl,
          signature: customerData.signature,
          latitude: customerData.gpsCoordinates.latitude,
          longitude: customerData.gpsCoordinates.longitude,
          shop_owner_name: customerData.shopOwnerName || null,
          shop_owner_birthday: customerData.shopOwnerBirthday || null,
          // Only a manager's form offers the rep; leave it alone otherwise.
          ...(worksAcrossAgencies && customerData.assignedTo ? { assigned_to: customerData.assignedTo } : {}),
        })
        .eq('id', editingCustomer.id);

      if (error) {
        console.error('Error updating customer:', error);
        
        // Check if it's a unique constraint violation
        if (error.code === '23505' && error.message.includes('unique_customer_phone_per_agency')) {
          toast({
            title: "Duplicate Customer",
            description: "Another customer with this phone number already exists in your agency.",
            variant: "destructive",
          });
        } else {
          toast({
            title: "Error",
            description: "Failed to update customer. Please try again.",
            variant: "destructive",
          });
        }
        return;
      }

      console.log('Customer updated successfully');
      toast({
        title: "Success",
        description: "Customer updated successfully!",
      });

      invalidateCustomerCache();
      await loadCustomers();
      setShowForm(false);
      setEditingCustomer(null);
    } catch (error) {
      console.error('Error updating customer:', error);
      toast({
        title: "Error",
        description: "Failed to update customer. Please try again.",
        variant: "destructive",
      });
    }
  };

  const handleEditCustomer = async (customer: Customer) => {
    // The list leaves the signature out to stay light. The edit form writes
    // the signature back on save, so it must be loaded first — otherwise
    // saving an edit would erase the customer's signature.
    const { data, error } = await supabase
      .from('customers')
      .select('signature')
      .eq('id', customer.id)
      .maybeSingle();
    if (error) {
      toast({
        title: 'Could not open customer',
        description: 'Check your connection and try again.',
        variant: 'destructive',
      });
      return;
    }
    setEditingCustomer({ ...customer, signature: data?.signature || undefined });
    setShowForm(true);
  };

  const handleCloseForm = () => {
    setShowForm(false);
    setEditingCustomer(null);
  };

  const handleViewCustomer = (customer: Customer) => {
    setSelectedCustomer(customer);
  };

  const handleSendPriceList = async (customer: Customer) => {
    if (!customer.phone) {
      toast({
        title: "No phone number",
        description: "This customer has no phone number on file.",
        variant: "destructive",
      });
      return;
    }

    setSendingPriceListId(customer.id);
    try {
      // Fetch the full product catalog, paginated — PostgREST caps unpaginated
      // selects at 1000 rows, which would silently truncate the price list.
      // Only products active both globally and for this customer's agency
      // belong in a price list sent to that customer.
      const products: { id: string; name: string; category: string; colors: string[] | null; sizes: string[] | null; selling_price: number; billing_price: number }[] = [];
      const pageSize = 1000;
      for (let from = 0; ; from += pageSize) {
        const { data: page, error } = await supabase
          .from('products')
          .select('id, name, category, colors, sizes, selling_price, billing_price')
          .eq('is_active', true)
          .order('category')
          .order('name')
          .range(from, from + pageSize - 1);

        if (error) throw error;
        if (!page || page.length === 0) break;

        products.push(...page);
        if (page.length < pageSize) break;
      }

      const excludedProductIds = await getExcludedProductIdsForAgency(customer.agencyId);
      const visibleProducts = products.filter(p => !excludedProductIds.has(p.id));

      const priceType = await getAgencyPriceType(customer.agencyId);

      const grouped = new Map<string, { name: string; color: string; size: string; price: number }[]>();
      for (const p of visibleProducts) {
        const list = grouped.get(p.category) || [];
        list.push({
          name: p.name,
          color: p.colors?.[0] || '',
          size: p.sizes?.[0] || '',
          price: getProductPriceForAgency(p, priceType),
        });
        grouped.set(p.category, list);
      }
      const categories = Array.from(grouped.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([category, categoryProducts]) => ({ category, products: categoryProducts }));

      const pdfUrl = await generateAndUploadPriceListPdf({
        customerId: customer.id,
        customerName: customer.name,
        agencyName: getAgencyName(customer.agencyId),
        date: new Date().toLocaleDateString('en-LK', { timeZone: 'Asia/Colombo' }),
        priceTypeLabel: getPriceTypeLabel(priceType),
        categories,
      });

      if (!pdfUrl) {
        toast({
          title: "Error",
          description: "Failed to generate the price list PDF. Please try again.",
          variant: "destructive",
        });
        return;
      }

      const smsSent = await sendSMS(customer.phone, SmsTemplates.priceListSent(customer.name, getAgencyName(customer.agencyId), pdfUrl));
      if (!smsSent) {
        toast({
          title: "SMS Failed",
          description: `The price list PDF was generated, but the text message to ${customer.name} failed to send. Please try again.`,
          variant: "destructive",
        });
        return;
      }

      toast({
        title: "Price List Sent",
        description: `Price list has been texted to ${customer.name}.`,
      });
    } catch (error) {
      console.error('Error sending price list:', error);
      const detail = error instanceof Error ? error.message : String(error);
      toast({
        title: "Error",
        description: `Failed to send price list: ${detail}`,
        variant: "destructive",
      });
    } finally {
      setSendingPriceListId(null);
    }
  };

  if (selectedCustomer) {
    return (
      <CustomerInvoiceDetails
        user={user}
        customer={selectedCustomer}
        onBack={() => setSelectedCustomer(null)}
      />
    );
  }

  if (showForm) {
    return (
      <CustomerForm
        user={user}
        customer={editingCustomer}
        onSubmit={editingCustomer ? handleUpdateCustomer : handleAddCustomer}
        onCancel={handleCloseForm}
        agencyOptions={worksAcrossAgencies ? selectableAgencies : undefined}
        defaultAgencyId={selectedAgencyFilter !== 'all' ? selectedAgencyFilter : undefined}
      />
    );
  }

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="flex justify-between items-center">
          <div>
            <h2 className="text-2xl font-bold text-gray-900">Customer Management</h2>
            <p className="text-gray-600">Loading customers...</p>
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[1, 2, 3].map((i) => (
            <Card key={i} className="animate-pulse">
              <CardHeader>
                <div className="h-4 bg-gray-200 rounded w-3/4"></div>
              </CardHeader>
              <CardContent>
                <div className="space-y-3">
                  <div className="h-3 bg-gray-200 rounded"></div>
                  <div className="h-3 bg-gray-200 rounded w-2/3"></div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>
    );
  }

  // Add a quick duplicate check function for the search
  const handleDuplicateCheck = async () => {
    if (!duplicateCheck.trim()) return;
    
    const agencyId = agencyForNewCustomer();

    if (!agencyId) {
      toast({
        title: "Agency required",
        description: "Select an agency before checking duplicates.",
        variant: "destructive",
      });
      return;
    }
    const isDuplicate = await checkForDuplicates(duplicateCheck, agencyId);
    
    if (isDuplicate) {
      toast({
        title: "Duplicate Found",
        description: "A customer with this phone number already exists.",
        variant: "destructive",
      });
    } else {
      toast({
        title: "No Duplicate",
        description: "This phone number is available.",
      });
    }
  };

  const renderCustomerCard = (customer: Customer) => (
          <Card 
            key={customer.id} 
            className="hover:shadow-md transition-shadow"
          >
            <CardHeader className="pb-3">
              <div className="flex justify-between items-start">
                <div className="flex items-start gap-3">
                  {/* Storefront Photo Thumbnail */}
                  {customer.storefrontPhoto ? (
                    <div 
                      className="relative cursor-pointer group"
                      onClick={() => handleImageClick(customer.storefrontPhoto!, customer.name)}
                    >
                      <img
                        src={thumbnailUrl(customer.storefrontPhoto, 48)}
                        alt={`${customer.name} storefront`}
                        loading="lazy"
                        decoding="async"
                        className="w-12 h-12 object-cover rounded border-2 border-gray-200 group-hover:border-blue-400 transition-colors"
                      />
                      <div className="absolute inset-0 bg-black bg-opacity-0 group-hover:bg-opacity-20 rounded transition-all flex items-center justify-center">
                        <ImageIcon className="h-4 w-4 text-white opacity-0 group-hover:opacity-100 transition-opacity" />
                      </div>
                    </div>
                  ) : (
                    <div className="w-12 h-12 bg-gray-100 rounded border-2 border-gray-200 flex items-center justify-center">
                      <ImageIcon className="h-4 w-4 text-gray-400" />
                    </div>
                  )}
                  <div>
                    <CardTitle className="text-lg">{customer.name}</CardTitle>
                    {customer.storefrontPhoto && (
                      <p className="text-xs text-gray-500 mt-1">Click photo to enlarge</p>
                    )}
                  </div>
                </div>
                <div className="flex flex-col items-end gap-1">
                  {worksAcrossAgencies && (
                    <Badge variant="secondary" className="text-xs">
                      {getAgencyName(customer.agencyId)}
                    </Badge>
                  )}
                  {vatRegistered.has(customer.id) && (
                    <Badge
                      variant="outline"
                      className={
                        vatRegistered.get(customer.id)
                          ? 'border-emerald-400 text-emerald-800 text-xs'
                          : 'border-slate-400 text-slate-600 text-xs'
                      }
                    >
                      <Receipt className="mr-1 h-3 w-3" />
                      {vatRegistered.get(customer.id) ? 'VAT registered' : 'VAT inactive'}
                    </Badge>
                  )}
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex items-start gap-2 text-sm text-gray-600">
                <Phone className="h-4 w-4 mt-0.5" />
                <div>
                  <div>{customer.phone}</div>
                  {customer.secondaryPhone && (
                    <div className="text-xs text-gray-500 mt-1">
                      Alt: {customer.secondaryPhone}
                    </div>
                  )}
                </div>
              </div>
              <div className="flex items-start gap-2 text-sm text-gray-600">
                <MapPin className="h-4 w-4 mt-0.5 flex-shrink-0" />
                <span className="line-clamp-2">{customer.address}</span>
              </div>
              <div className="flex items-center gap-2 text-sm text-gray-600">
                <Building className="h-4 w-4" />
                <span>Added {customer.createdAt.toLocaleDateString()}</span>
              </div>
              <div className="flex gap-2 pt-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleViewCustomer(customer)}
                  className="flex items-center gap-1"
                >
                  <Eye className="h-4 w-4" />
                  View Details
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => handleEditCustomer(customer)}
                  className="flex items-center gap-1"
                >
                  Edit
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setVatCustomer(customer)}
                  className="flex items-center gap-1"
                >
                  <Receipt className="h-4 w-4" />
                  {vatRegistered.has(customer.id) ? 'VAT details' : 'Register for VAT'}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleSendPriceList(customer)}
                  disabled={sendingPriceListId === customer.id}
                  className="flex items-center gap-1"
                >
                  <Send className="h-4 w-4" />
                  {sendingPriceListId === customer.id ? 'Sending...' : 'Send Price List'}
                </Button>
              </div>
            </CardContent>
          </Card>
  );

  const customerGrid = (list: Customer[]) => (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
      {list.map(renderCustomerCard)}
    </div>
  );

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h2 className="text-2xl font-bold text-gray-900">Customer Management</h2>
          <p className="text-gray-600 flex items-center gap-2">
            {worksAcrossAgencies
              ? `Customers across ${access.isSuperuser ? 'all agencies' : `your ${selectableAgencies.length} agencies`} (${customers.length} total)`
              : 'Your agency customers'}
            <Badge variant="secondary" className="bg-green-100 text-green-800 flex items-center gap-1">
              <AlertTriangle className="h-3 w-3" />
              Duplicate Protection
            </Badge>
          </p>
        </div>
        <Button onClick={() => setShowForm(true)} className="bg-blue-600 hover:bg-blue-700">
          <Plus className="h-4 w-4 mr-2" />
          Add Customer
        </Button>
      </div>

      {/* Duplicate Check Tool */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            <AlertTriangle className="h-5 w-5" />
            Quick Duplicate Check
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex gap-4">
            <Input
              placeholder="Enter phone number to check for duplicates..."
              value={duplicateCheck}
              onChange={(e) => setDuplicateCheck(e.target.value)}
              className="flex-1"
            />
            <Button onClick={handleDuplicateCheck} variant="outline">
              Check Duplicate
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Search and Filter */}
      <div className="flex gap-4">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 h-4 w-4" />
          <Input
            placeholder="Search customers by name or phone..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="pl-10"
          />
        </div>
        
        {/* Agency filter, for anyone who works in more than one agency */}
        {worksAcrossAgencies && (
          <div className="relative min-w-[200px]">
            <Filter className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 h-4 w-4 z-10" />
            <Select value={selectedAgencyFilter} onValueChange={setSelectedAgencyFilter}>
              <SelectTrigger className="pl-10">
                <SelectValue placeholder="Filter by agency" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Agencies</SelectItem>
                {selectableAgencies.map((agency) => (
                  <SelectItem key={agency.id} value={agency.id}>
                    {agency.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
      </div>

      {/* Customer list: grouped by agency for anyone who works in several */}
      {worksAcrossAgencies && selectedAgencyFilter === 'all' ? (
        <div className="space-y-8">
          {customersByAgency.map(group => (
            <div key={group.agencyId} className="space-y-3">
              <div className="flex items-center gap-2 border-b pb-2">
                <Building className="h-4 w-4 text-gray-500" />
                <h3 className="text-lg font-semibold text-gray-900">{group.agencyName}</h3>
                <Badge variant="secondary" className="text-xs">
                  {group.customers.length} {group.customers.length === 1 ? 'customer' : 'customers'}
                </Badge>
              </div>
              {customerGrid(
                expandedAgencies.has(group.agencyId)
                  ? group.customers
                  : group.customers.slice(0, GROUP_PREVIEW),
              )}
              {!expandedAgencies.has(group.agencyId) && group.customers.length > GROUP_PREVIEW && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setExpandedAgencies(previous => new Set(previous).add(group.agencyId))}
                >
                  Show all {group.customers.length} customers of {group.agencyName}
                </Button>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="space-y-4">
          {customerGrid(filteredCustomers.slice(0, visibleCount))}
          {filteredCustomers.length > visibleCount && (
            <div className="flex justify-center">
              <Button variant="outline" onClick={() => setVisibleCount(count => count + PAGE_SIZE)}>
                Show more ({filteredCustomers.length - visibleCount} remaining)
              </Button>
            </div>
          )}
        </div>
      )}

      {filteredCustomers.length === 0 && !loading && (
        <div className="text-center py-12">
          <Building className="h-12 w-12 text-gray-400 mx-auto mb-4" />
          <h3 className="text-lg font-medium text-gray-900 mb-2">No customers found</h3>
          <p className="text-gray-600 mb-4">
            {searchTerm ? 'Try adjusting your search terms' : 'Get started by adding your first customer'}
          </p>
          {!searchTerm && (
            <Button onClick={() => setShowForm(true)} className="bg-blue-600 hover:bg-blue-700">
              <Plus className="h-4 w-4 mr-2" />
              Add Customer
            </Button>
          )}
        </div>
      )}

      {/* Image Modal */}
      {selectedImage && (
        <ImageModal
          isOpen={imageModalOpen}
          onClose={closeImageModal}
          imageUrl={selectedImage.url}
          title={selectedImage.title}
        />
      )}

      <VatRegistrationDialog
        user={user}
        customer={
          vatCustomer
            ? {
                id: vatCustomer.id,
                name: vatCustomer.name,
                address: vatCustomer.address,
                phone: vatCustomer.phone,
              }
            : null
        }
        open={vatCustomer !== null}
        onClose={() => setVatCustomer(null)}
        onSaved={() => void refreshVatRegistrations()}
      />
    </div>
  );
};

export default DuplicatePreventionCustomerManagement;
