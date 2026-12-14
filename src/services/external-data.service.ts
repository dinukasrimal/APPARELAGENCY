// External data service for accessing external database tables
import { supabase } from '@/integrations/supabase/client';
import { externalSupabase, isExternalClientConfigured } from '@/integrations/supabase/external-client';
import { User } from '@/types/auth';
import { fetchAllSupabaseRows } from '@/utils/supabasePagination';
import { monthStartDate, monthEndDate } from '@/utils/dateRange';

// Types for external data (matching local external tables schema)
export interface ExternalSalesTarget {
  id: string;
  customer_name: string; // This matches agency names
  target_year: number;
  target_months: string; // e.g., "Q1", "Jan-Mar", etc.
  base_year?: number | null;
  target_data?: any | null; // JSON data containing category breakdowns
  initial_total_value?: number;
  adjusted_total_value?: number;
  percentage_increase?: number;
  created_at?: string;
  updated_at?: string;
  created_by?: string | null;
  // Additional fields that might exist in your external sales_targets table
  [key: string]: any;
}

export interface ExternalInvoice {
  id: string;
  name?: string | null;
  partner_name: string; // This matches agency names
  date_order?: string;
  amount_total?: number;
  state?: string | null;
  order_lines?: any; // JSON data containing product categories
  // Additional fields that might exist in your external invoices table
  [key: string]: any;
}

export interface ExternalDataFilters {
  agencyId?: string | null; // This app's agency id; preferred over a name
  agencyName?: string;  // Deprecated: use userName instead
  userName?: string;
  year?: number;
  quarter?: string;
  startDate?: string;
  endDate?: string;
}

export class ExternalDataService {
  private static instance: ExternalDataService;

  public static getInstance(): ExternalDataService {
    if (!ExternalDataService.instance) {
      ExternalDataService.instance = new ExternalDataService();
    }
    return ExternalDataService.instance;
  }

  private constructor() {}

  private escapeFilterValue(value: string) {
    return value.replace(/"/g, '\\"');
  }

  private async getMergedCustomers(primaryCustomer: string): Promise<string[]> {
    try {
      const { data: groups, error: groupError } = await externalSupabase
        .from('customer_merge_groups')
        .select('id, merge_type')
        .eq('primary_customer', primaryCustomer)
        .eq('merge_type', 'customer');

      if (groupError || !groups || groups.length === 0) {
        return [];
      }

      const groupIds = groups.map((g: any) => g.id);
      const { data: members, error: memberError } = await externalSupabase
        .from('customer_merge_members')
        .select('merged_customer, merge_group_id')
        .in('merge_group_id', groupIds);

      if (memberError || !members) {
        return [];
      }

      return Array.from(
        new Set(
          members
            .map((m: any) => m.merged_customer)
            .filter((name: string | null) => !!name)
        )
      ) as string[];
    } catch (error) {
      console.warn('Failed to load merged customers:', error);
      return [];
    }
  }

  private async getMergedInvoiceIds(primaryCustomer: string): Promise<string[]> {
    try {
      // Invoice merges live in customer_invoice_merges
      const { data: invoiceMerges, error: invoiceMergeError } = await externalSupabase
        .from('customer_invoice_merges')
        .select('invoice_id')
        .eq('primary_customer', primaryCustomer);

      if (invoiceMergeError || !invoiceMerges) {
        return [];
      }

      return Array.from(
        new Set(
          invoiceMerges
            .map((m: any) => m.invoice_id)
            .filter((id: string | null) => !!id)
        )
      ) as string[];
    } catch (error) {
      console.warn('Failed to load merged invoices:', error);
      return [];
    }
  }

  /**
   * Check if external data service is available
   */
  public isAvailable(): boolean {
    return isExternalClientConfigured();
  }

  /**
   * Find matching external customer name for a given user name
   */
  private async findMatchingExternalCustomerName(userName: string): Promise<string | null> {
    try {
      // An explicit alias always wins — it's the escape hatch for names the
      // fuzzy matching below cannot bridge (e.g. "IMAS AGENCY" -> "MR.IMAS").
      const { data: alias } = await supabase
        .from('external_target_aliases')
        .select('external_customer_name')
        .ilike('local_name', userName.trim())
        .maybeSingle();

      if (alias?.external_customer_name) {
        console.log(`Alias match: "${userName}" -> "${alias.external_customer_name}"`);
        return alias.external_customer_name;
      }

      // First try exact match
      const { data: exactMatch } = await externalSupabase
        .from('sales_targets')
        .select('customer_name')
        .eq('customer_name', userName)
        .limit(1);

      if (exactMatch && exactMatch.length > 0) {
        console.log(`Exact match found: "${userName}"`);
        return userName;
      }

      // Get all unique customer names for fuzzy matching
      const { data: allCustomers } = await externalSupabase
        .from('sales_targets')
        .select('customer_name')
        .not('customer_name', 'is', null);

      const uniqueCustomers = [...new Set(allCustomers?.map(c => c.customer_name) || [])];
      
      // Try fuzzy matching
      const normalizedUser = userName.toLowerCase().trim();
      
      // Look for partial matches
      const fuzzyMatch = uniqueCustomers.find(customerName => {
        const normalizedCustomer = customerName.toLowerCase().trim();
        
        // Check if user name is contained in customer name or vice versa
        if (normalizedCustomer.includes(normalizedUser) || 
            normalizedUser.includes(normalizedCustomer) ||
            normalizedCustomer.startsWith(normalizedUser) ||
            normalizedUser.startsWith(normalizedCustomer)) {
          return true;
        }
        
        // Handle word order differences
        const userWords = normalizedUser.split(/\s+/);
        const customerWords = normalizedCustomer.split(/[\s\-]+/);
        
        // Check if all words from user exist in customer (in any order)
        const allUserWordsFound = userWords.every(word => 
          customerWords.some(customerWord => 
            customerWord.includes(word) || word.includes(customerWord)
          )
        );
        
        // Check if all words from customer exist in user (in any order)
        const allCustomerWordsFound = customerWords.every(word => 
          userWords.some(userWord => 
            userWord.includes(word) || word.includes(userWord)
          )
        );
        
        return allUserWordsFound && userWords.length >= 2 && customerWords.length >= 2;
      });

      if (fuzzyMatch) {
        console.log(`Fuzzy match found: "${userName}" -> "${fuzzyMatch}"`);
        return fuzzyMatch;
      }

      console.log(`No match found for user: "${userName}"`);
      return null;
    } catch (error) {
      console.error('Error finding matching external customer name:', error);
      return null;
    }
  }

  /**
   * Sales targets, read from THIS app's targets (Set Targets screen).
   *
   * Targets used to live in a separate external project and were matched to an
   * agency by name. They were imported into agency_sales_targets, and new ones
   * are only ever set here, so reading the external table showed nothing for
   * agencies whose names differ and never showed a newly set target. The rows
   * are returned in the old shape so every screen that reads them keeps working.
   */
  public async getSalesTargets(filters: ExternalDataFilters = {}): Promise<{
    data: ExternalSalesTarget[];
    error: string | null;
  }> {
    try {
      let agencyId = filters.agencyId || null;
      const searchName = (filters.userName || filters.agencyName || '').trim();

      if (!agencyId && searchName) {
        // Compare trimmed and case-insensitively: some agency names carry
        // stray spaces (e.g. "OSHADA ").
        const { data: agencyRows } = await supabase.from('agencies').select('id, name');
        const wanted = searchName.toLowerCase();
        const agency = (agencyRows || []).find((a) => (a.name || '').trim().toLowerCase() === wanted);
        if (!agency) return { data: [], error: null };
        agencyId = agency.id;
      }

      const rows = await fetchAllSupabaseRows<Record<string, unknown>>(() => {
        // Cast: the generated database types predate per-person targets.
        let q = supabase
          .from('agency_sales_targets' as 'profiles')
          .select('id, agency_id, user_id, year, months, base_year, created_at, agencies(name), agency_sales_target_lines(product_category, quantity, value)' as '*')
          .order('id');
        if (agencyId) q = q.filter('agency_id', 'eq', agencyId);
        if (filters.year) q = q.filter('year', 'eq', filters.year);
        return q as never;
      });

      const data: ExternalSalesTarget[] = rows.map((row) => {
        const lines = (row.agency_sales_target_lines as Array<{ product_category: string; quantity: number | null; value: number | null }> | null) || [];
        const total = lines.reduce((sum, l) => sum + Number(l.value || 0), 0);
        const months = ((row.months as number[] | null) || []).map((m) => String(m).padStart(2, '0'));
        return {
          id: row.id as string,
          agency_id: row.agency_id as string,
          user_id: (row.user_id as string | null) ?? null,
          customer_name: ((row.agencies as { name?: string } | null)?.name) || '',
          target_year: Number(row.year),
          target_months: months as unknown as string,
          base_year: (row.base_year as number | null) ?? null,
          target_data: lines.map((l) => ({
            product_category: l.product_category,
            quantity: Number(l.quantity || 0),
            value: Number(l.value || 0),
          })),
          initial_total_value: total,
          adjusted_total_value: total,
          created_at: row.created_at as string,
        };
      });

      return { data, error: null };
    } catch (error) {
      console.error('Exception in getSalesTargets:', error);
      return {
        data: [],
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  }

  /**
   * What an agency billed in this app across a target's months.
   * Same source and filters as getInternalSalesData.
   */
  public async calculateAppAchievement(
    agencyId: string,
    targetMonths: string | string[],
    year: number
  ): Promise<number> {
    const months = this.parseTargetMonths(targetMonths);
    const first = months.length ? Math.min(...months) : 1;
    const last = months.length ? Math.max(...months) : 12;
    const startDate = monthStartDate(year, first);
    const endDate = monthEndDate(year, last);
    const rows = await fetchAllSupabaseRows<{ total: number | null }>(() =>
      supabase
        .from('invoices')
        .select('total')
        .eq('agency_id', agencyId)
        .gte('created_at', new Date(`${startDate}T00:00:00`).toISOString())
        .lte('created_at', new Date(`${endDate}T23:59:59.999`).toISOString())
    );
    return rows.reduce((sum, r) => sum + Number(r.total || 0), 0);
  }

  /**
   * Fetch invoices from external project
   */
  public async getInvoices(filters: ExternalDataFilters = {}): Promise<{
    data: ExternalInvoice[];
    error: string | null;
  }> {
    try {
      if (!this.isAvailable()) {
        return {
          data: [],
          error: 'External data service not configured'
        };
      }

      console.log('🧾 Fetching external invoices with filters:', filters);

      let baseQuery = externalSupabase
        .from('invoices')
        .select('*', { count: 'exact' });

      // Apply filters with fuzzy matching for user names
      const searchName = (filters.userName || filters.agencyName || '').trim(); // Support both for backward compatibility
      if (searchName) {
        const matchingCustomerName = await this.findMatchingExternalCustomerName(searchName);
        const mergedCustomers = await this.getMergedCustomers(searchName);
        const mergedInvoiceIds = await this.getMergedInvoiceIds(searchName);

        const partnerNames = [searchName];
        if (matchingCustomerName) {
          partnerNames.unshift(matchingCustomerName);
        }
        if (mergedCustomers.length > 0) {
          partnerNames.push(...mergedCustomers);
        }

        const uniquePartnerNames = Array.from(new Set(partnerNames)).filter(Boolean);

        const filterParts = uniquePartnerNames.map(
          (name) => `partner_name.eq."${this.escapeFilterValue(name)}"`
        );
        filterParts.push(`partner_name.ilike.%${searchName}%`);
        if (matchingCustomerName) {
          filterParts.unshift(`partner_name.eq."${this.escapeFilterValue(matchingCustomerName)}"`);
        }
        if (searchName.toUpperCase() === 'NEXUS MARKETING') {
          filterParts.unshift(`partner_name.eq."NEXUS MARKETING"`);
        }
        if (mergedInvoiceIds.length > 0) {
          filterParts.push(`id.in.(${mergedInvoiceIds.join(',')})`);
        }
        baseQuery = baseQuery.or(filterParts.join(','));
      }

      // Only apply date filters if we know the date column exists
      if (filters.startDate || filters.endDate) {
        try {
          if (filters.startDate) {
            baseQuery = baseQuery.gte('date_order', filters.startDate);
          }
          if (filters.endDate) {
            // Use exclusive upper bound by adding 1 day to end date
            const end = new Date(`${filters.endDate}T00:00:00Z`);
            const endPlusOne = new Date(end.getTime() + 24 * 60 * 60 * 1000);
            const endPlusOneStr = endPlusOne.toISOString().split('T')[0];
            baseQuery = baseQuery.lt('date_order', endPlusOneStr);
          }
        } catch (error) {
          console.warn('Date filtering not supported, skipping date filters');
        }
      }

      // Fetch all rows in pages (Supabase default limit is 1000)
      const pageSize = 1000;
      let from = 0;
      let to = pageSize - 1;
      let allRows: any[] = [];
      let hasMore = true;

      while (hasMore) {
        // Build paged query fresh each loop to avoid mutation side effects
        const { data, error, count } = await baseQuery.range(from, to);

        if (error) {
          console.error('Error fetching external invoices:', error);
          return {
            data: [],
            error: error.message
          };
        }

        allRows = allRows.concat(data || []);

        // Stop if we fetched all rows
        if (!count || allRows.length >= count || (data || []).length < pageSize) {
          hasMore = false;
        } else {
          from += pageSize;
          to += pageSize;
        }
      }

      console.log(`🧾 Fetched ${allRows.length} external invoices for date range ${filters.startDate} to ${filters.endDate}`);
      
      // Log some sample invoice dates for debugging
      if (allRows.length > 0) {
        console.log('📋 Sample invoice dates:', allRows.slice(0, 3).map(inv => ({ 
          id: inv.id, 
          date_order: inv.date_order, 
          amount_total: inv.amount_total 
        })));
      }

      return {
        data: allRows,
        error: null
      };
    } catch (error) {
      console.error('Exception in getInvoices:', error);
      return {
        data: [],
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  }

  /**
   * Parse month numbers from target_months string
   * Handles formats like "07,08,09", "1,2,3", "Jan,Feb,Mar", "Q1", etc.
   */
  public parseTargetMonths(targetMonths: string | string[] | null | undefined): number[] {
    const months: number[] = [];
    
    // Handle null or undefined
    if (!targetMonths) {
      console.warn('Invalid targetMonths value:', targetMonths);
      return months; // Return empty array
    }
    
    // Handle array format (like ['07', '08', '09'])
    if (Array.isArray(targetMonths)) {
      console.log('📅 Parsing targetMonths array:', targetMonths);
      for (const monthStr of targetMonths) {
        const monthNum = parseInt(monthStr.toString());
        if (monthNum >= 1 && monthNum <= 12) {
          months.push(monthNum);
        }
      }
      console.log('📅 Parsed months from array:', months);
      return months;
    }
    
    // Handle non-string values
    if (typeof targetMonths !== 'string') {
      console.warn('Invalid targetMonths value (not string or array):', targetMonths);
      return months; // Return empty array
    }
    
    const normalizedTargetMonths = targetMonths.trim();
    if (!normalizedTargetMonths) {
      console.warn('Empty targetMonths string');
      return months;
    }
    
    // Handle comma-separated month numbers like "07,08,09"
    if (normalizedTargetMonths.includes(',')) {
      const monthStrings = normalizedTargetMonths.split(',').map(m => m.trim());
      for (const monthStr of monthStrings) {
        const monthNum = parseInt(monthStr);
        if (monthNum >= 1 && monthNum <= 12) {
          months.push(monthNum);
        }
      }
    }
    // Handle quarter notation
    else if (normalizedTargetMonths.includes('Q1')) {
      months.push(1, 2, 3);
    } else if (normalizedTargetMonths.includes('Q2')) {
      months.push(4, 5, 6);
    } else if (normalizedTargetMonths.includes('Q3')) {
      months.push(7, 8, 9);
    } else if (normalizedTargetMonths.includes('Q4')) {
      months.push(10, 11, 12);
    }
    // Handle month names
    else if (normalizedTargetMonths.toLowerCase().includes('jan')) {
      months.push(1);
    } else if (normalizedTargetMonths.toLowerCase().includes('feb')) {
      months.push(2);
    } else if (normalizedTargetMonths.toLowerCase().includes('mar')) {
      months.push(3);
    } else if (normalizedTargetMonths.toLowerCase().includes('apr')) {
      months.push(4);
    } else if (normalizedTargetMonths.toLowerCase().includes('may')) {
      months.push(5);
    } else if (normalizedTargetMonths.toLowerCase().includes('jun')) {
      months.push(6);
    } else if (normalizedTargetMonths.toLowerCase().includes('jul')) {
      months.push(7);
    } else if (normalizedTargetMonths.toLowerCase().includes('aug')) {
      months.push(8);
    } else if (normalizedTargetMonths.toLowerCase().includes('sep')) {
      months.push(9);
    } else if (normalizedTargetMonths.toLowerCase().includes('oct')) {
      months.push(10);
    } else if (normalizedTargetMonths.toLowerCase().includes('nov')) {
      months.push(11);
    } else if (normalizedTargetMonths.toLowerCase().includes('dec')) {
      months.push(12);
    }

    return months;
  }

  /**
   * Convert month numbers to quarter
   */
  public monthsToQuarter(months: number[]): 'Q1' | 'Q2' | 'Q3' | 'Q4' {
    if (months.length === 0) return 'Q1';
    
    // Get the first month to determine quarter
    const firstMonth = Math.min(...months);
    
    if (firstMonth <= 3) return 'Q1';
    if (firstMonth <= 6) return 'Q2';
    if (firstMonth <= 9) return 'Q3';
    return 'Q4';
  }

  /**
   * Get category breakdown from target data
   */
  public getTargetCategories(targetData: any): Array<{category: string, target: number}> {
    const categories: Array<{category: string, target: number}> = [];
    
    console.log('📋 Extracting categories from target_data:', targetData);
    
    try {
      // Handle user's specific structure: array of objects with product_category and value
      if (Array.isArray(targetData)) {
        console.log('📋 Processing target_data as array with', targetData.length, 'items');
        targetData.forEach((item: any) => {
          if (item.product_category && item.value !== undefined) {
            categories.push({
              category: item.product_category,
              target: Number(item.value)
            });
            console.log(`📋 Added category: ${item.product_category} = Rs ${Number(item.value).toLocaleString()}`);
          }
        });
      }
      // Fallback: Handle other possible structures for backward compatibility
      else if (targetData && typeof targetData === 'object') {
        // Option 1: Direct categories array
        if (targetData.categories && Array.isArray(targetData.categories)) {
          targetData.categories.forEach((cat: any) => {
            if (cat.category && (cat.target || cat.amount)) {
              categories.push({
                category: cat.category,
                target: Number(cat.target || cat.amount)
              });
            }
          });
        }
        
        // Option 2: product_category field
        if (targetData.product_category) {
          if (Array.isArray(targetData.product_category)) {
            targetData.product_category.forEach((cat: any) => {
              if (cat.category && (cat.target || cat.amount)) {
                categories.push({
                  category: cat.category,
                  target: Number(cat.target || cat.amount)
                });
              }
            });
          } else if (typeof targetData.product_category === 'object') {
            // Single category object
            if (targetData.product_category.category && (targetData.product_category.target || targetData.product_category.amount)) {
              categories.push({
                category: targetData.product_category.category,
                target: Number(targetData.product_category.target || targetData.product_category.amount)
              });
            }
          }
        }
        
        // Option 3: Direct category keys as properties
        Object.keys(targetData).forEach(key => {
          if (key.toLowerCase().includes('category') && targetData[key]) {
            const categoryData = targetData[key];
            if (typeof categoryData === 'object' && (categoryData.target || categoryData.amount)) {
              categories.push({
                category: categoryData.name || key,
                target: Number(categoryData.target || categoryData.amount)
              });
            } else if (typeof categoryData === 'number') {
              // Direct number value
              categories.push({
                category: key,
                target: Number(categoryData)
              });
            }
          }
        });
      }
    } catch (error) {
      console.error('Error parsing target categories:', error);
    }
    
    console.log('📋 Extracted target categories:', categories);
    return categories;
  }

  /**
   * Calculate category-wise achievement from invoices
   */
  public async calculateCategoryAchievement(
    userName: string,
    targetMonths: string | string[],
    year: number,
    categories: string[]
  ): Promise<Array<{category: string, achieved: number}>> {
    try {
      if (!this.isAvailable()) {
        console.log('External data service not available for category achievement calculation');
        return [];
      }

      console.log(`🎯 Calculating category achievement for ${userName}, categories: ${categories.join(', ')}`);

      // Parse target months to get actual month numbers
      const months = this.parseTargetMonths(targetMonths);
      
      let startDate: string;
      let endDate: string;
      
      if (months.length === 0) {
        console.log('⚠️ No valid months found in target_months, defaulting to full year');
        startDate = `${year}-01-01`;
        endDate = `${year}-12-31`;
      } else {
        // Calculate date range based on actual months
        const minMonth = Math.min(...months);
        const maxMonth = Math.max(...months);
        
        startDate = monthStartDate(year, minMonth);
        // Date-only: getInvoices turns this into an exclusive "< end + 1 day",
        // so the last day is included. A time suffix here made the string
        // unparseable, and the failure was swallowed — dropping the date
        // filter altogether and counting every invoice ever recorded.
        endDate = monthEndDate(year, maxMonth);
        
        console.log(`📆 Date range for category achievement: ${startDate} to ${endDate}`);
      }

      // Use endDate inclusive by passing date-only (getInvoices adds < end+1day)
      const { data: invoices, error } = await this.getInvoices({
        userName,
        startDate,
        endDate
      });

      if (error) {
        console.error('Error getting invoices for category achievement calculation:', error);
        return [];
      }

      // Process invoices to extract category achievements
      const categoryAchievements: Array<{category: string, achieved: number}> = [];
      
      categories.forEach(category => {
        let categoryTotal = 0;
        
        invoices.forEach(invoice => {
          try {
            // Parse order_lines to find products in this category
            if (invoice.order_lines) {
              let orderLines = invoice.order_lines;
              
              // Handle if order_lines is a string (JSON)
              if (typeof orderLines === 'string') {
                orderLines = JSON.parse(orderLines);
              }
              
              // Handle array of order lines (user's specific structure)
              if (Array.isArray(orderLines)) {
                orderLines.forEach((line: any) => {
                  if (line.product_category === category) {
                    // Calculate as qty_delivered * price_unit per user's requirement
                    const qtyDelivered = Number(line.qty_delivered || 0);
                    const priceUnit = Number(line.price_unit || 0);
                    const lineTotal = qtyDelivered * priceUnit;
                    categoryTotal += lineTotal;
                    console.log(`📋 ${category}: ${qtyDelivered} x Rs ${priceUnit} = Rs ${lineTotal}`);
                  }
                });
              } else if (typeof orderLines === 'object') {
                // Single order line object or object with category breakdown
                if (orderLines.product_category === category) {
                  // Calculate as qty_delivered * price_unit for single line
                  const qtyDelivered = Number(orderLines.qty_delivered || 0);
                  const priceUnit = Number(orderLines.price_unit || 0);
                  const lineTotal = qtyDelivered * priceUnit;
                  categoryTotal += lineTotal;
                  
                  // Fallback to other fields if qty_delivered/price_unit not available
                  if (lineTotal === 0) {
                    categoryTotal += Number(orderLines.price_total || orderLines.subtotal || orderLines.total_amount || orderLines.amount || 0);
                  }
                }
                
                // Also check if it's a category breakdown object
                if (orderLines[category]) {
                  categoryTotal += Number(orderLines[category]);
                }
              }
            }
          } catch (error) {
            console.error('Error parsing order_lines for invoice:', invoice.id, error);
          }
        });
        
        categoryAchievements.push({
          category: category,
          achieved: categoryTotal
        });
        
        console.log(`📊 Category ${category}: Rs ${categoryTotal.toLocaleString()}`);
      });

      console.log('📊 Final category achievements:', categoryAchievements);
      return categoryAchievements;
    } catch (error) {
      console.error('Error calculating category achievement:', error);
      return [];
    }
  }

  /**
   * Per-category external achievement for an explicit date range.
   * Sums qty_delivered * price_unit from external invoice order_lines, grouped
   * by product_category. Pass userName = null/'' to aggregate ALL agencies.
   * Returns a map keyed by UPPER-CASED trimmed category name.
   */
  public async getExternalCategoryAchievement(
    userName: string | null,
    startDate: string,
    endDate: string
  ): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    try {
      const { data: invoices, error } = await this.getInvoices({
        userName: userName || undefined,
        startDate,
        endDate,
      });
      if (error || !invoices) return result;

      const addLine = (line: any) => {
        if (!line || !line.product_category) return;
        const key = String(line.product_category).toUpperCase().trim();
        const qty = Number(line.qty_delivered || 0);
        const price = Number(line.price_unit || 0);
        let amount = qty * price;
        if (!amount) {
          amount = Number(line.price_total || line.subtotal || line.total_amount || line.amount || 0);
        }
        if (!amount) return;
        result.set(key, (result.get(key) || 0) + amount);
      };

      invoices.forEach((invoice: any) => {
        let orderLines = invoice.order_lines;
        if (!orderLines) return;
        try {
          if (typeof orderLines === 'string') orderLines = JSON.parse(orderLines);
        } catch { return; }
        if (Array.isArray(orderLines)) {
          orderLines.forEach(addLine);
        } else if (typeof orderLines === 'object') {
          addLine(orderLines);
        }
      });
    } catch (e) {
      console.error('getExternalCategoryAchievement error:', e);
    }
    return result;
  }

  /**
   * Calculate achievement for external targets based on external invoices
   */
  public async calculateExternalAchievement(
    userName: string,
    targetMonths: string,
    year: number
  ): Promise<number> {
    try {
      if (!this.isAvailable()) {
        console.log('External data service not available for achievement calculation');
        return 0;
      }

      console.log(`🎯 Calculating external achievement for ${userName}, target_months: "${targetMonths}" for year ${year}`);

      // Parse target months to get actual month numbers
      const months = this.parseTargetMonths(targetMonths);
      console.log(`📅 Parsed months from "${targetMonths}":`, months);
      
      let startDate: string;
      let endDate: string;
      
      if (months.length === 0) {
        console.log('⚠️ No valid months found in target_months, defaulting to full year');
        startDate = `${year}-01-01`;
        endDate = `${year}-12-31`;
      } else {
        // Calculate date range based on actual months
        const minMonth = Math.min(...months);
        const maxMonth = Math.max(...months);
        
        startDate = `${year}-${minMonth.toString().padStart(2, '0')}-01`;
        // Use UTC to avoid timezone shifting the last day
        endDate = new Date(Date.UTC(year, maxMonth, 0)).toISOString().split('T')[0];
        
        console.log(`📆 Target covers months ${months.join(',')} (${minMonth} to ${maxMonth})`);
        console.log(`📆 Date range for achievement calculation: ${startDate} to ${endDate}`);
      }

      const { data: invoices, error } = await this.getInvoices({
        userName,
        startDate,
        endDate
      });

      if (error) {
        console.error('Error getting invoices for achievement calculation:', error);
        return 0;
      }

      // Sum up the total amounts
      const totalAchieved = invoices.reduce((sum, invoice) => {
        return sum + Number(invoice.amount_total);
      }, 0);

      console.log(`💰 External achievement calculated: Rs ${totalAchieved.toLocaleString()} from ${invoices.length} invoices`);
      console.log(`📊 Target period: ${targetMonths} (months: ${months.join(',')}) - Achievement period: ${startDate} to ${endDate}`);

      return totalAchieved;
    } catch (error) {
      console.error('Error calculating external achievement:', error);
      return 0;
    }
  }

  /**
   * Get complete category breakdown for a target (both targets and achievements)
   */
  public async getCategoryBreakdown(
    target: ExternalSalesTarget
  ): Promise<Array<{category: string, target: number, achieved: number, percentage: number}>> {
    try {
      console.log('🔍 Getting category breakdown for target:', target.id);
      
      // Extract categories from target data
      const targetCategories = this.getTargetCategories(target.target_data);
      
      if (targetCategories.length === 0) {
        console.log('⚠️ No categories found in target data, returning empty breakdown');
        return [];
      }
      
      // Get category names for achievement calculation
      const categoryNames = targetCategories.map(cat => cat.category);
      
      // Calculate achievements for each category
      const categoryAchievements = await this.calculateCategoryAchievement(
        target.customer_name,
        target.target_months,
        target.target_year,
        categoryNames
      );
      
      // Combine target and achievement data
      const breakdown = targetCategories.map(targetCat => {
        const achievementData = categoryAchievements.find(ach => ach.category === targetCat.category);
        const achieved = achievementData ? achievementData.achieved : 0;
        const totalTarget = target.adjusted_total_value || target.initial_total_value;
        const percentage = totalTarget > 0 ? (targetCat.target / totalTarget) * 100 : 0;
        
        return {
          category: targetCat.category,
          target: targetCat.target,
          achieved: achieved,
          percentage: percentage
        };
      });
      
      console.log('📊 Category breakdown result:', breakdown);
      return breakdown;
      
    } catch (error) {
      console.error('Error getting category breakdown:', error);
      return [];
    }
  }

  /**
   * Get available agency names from external data
   */
  public async getAvailableAgencyNames(): Promise<{
    salesTargetAgencies: string[];
    invoiceAgencies: string[];
    error: string | null;
  }> {
    try {
      if (!this.isAvailable()) {
        return {
          salesTargetAgencies: [],
          invoiceAgencies: [],
          error: 'External data service not configured'
        };
      }

      const [targetsResult, invoicesResult] = await Promise.all([
        externalSupabase
          .from('sales_targets')
          .select('customer_name')
          .not('customer_name', 'is', null),
        externalSupabase
          .from('invoices')
          .select('partner_name')
          .not('partner_name', 'is', null)
      ]);

      const salesTargetAgencies = targetsResult.data
        ? [...new Set(targetsResult.data.map(item => item.customer_name))]
        : [];

      const invoiceAgencies = invoicesResult.data
        ? [...new Set(invoicesResult.data.map(item => item.partner_name))]
        : [];

      return {
        salesTargetAgencies,
        invoiceAgencies,
        error: null
      };
    } catch (error) {
      console.error('Error getting available agency names:', error);
      return {
        salesTargetAgencies: [],
        invoiceAgencies: [],
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  }

  /**
   * Fetch internal sales data for logged-in user
   */
  public async getInternalSalesData(
    user: User,
    startDate: string,
    endDate: string,
    agencyId?: string | null
  ): Promise<{
    data: Array<{totalAmount: number, invoiceCount: number}>;
    error: string | null;
  }> {
    try {
      console.log('🏠 Fetching internal sales data for user:', user.name, 'from', startDate, 'to', endDate, 'agency:', agencyId || 'role default');
      
      const data = await fetchAllSupabaseRows<{ total: number | null; created_at: string | null }>(() => {
        let query = supabase
          .from('invoices')
          .select('total, created_at')
          // Parsed without a 'Z' so they are local-time instants: a month runs
          // local midnight to local midnight, not UTC.
          .gte('created_at', new Date(`${startDate}T00:00:00`).toISOString())
          .lte('created_at', new Date(`${endDate}T23:59:59.999`).toISOString());

        if (agencyId) {
          query = query.eq('agency_id', agencyId);
        } else if (user.role === 'agent') {
          query = query.eq('created_by', user.id);
        } else if (user.role === 'agency') {
          query = query.eq('agency_id', user.agencyId);
        }

        return query;
      });

      // Calculate total amount and count
      const totalAmount = data.reduce((sum, invoice) => sum + Number(invoice.total || 0), 0);
      const invoiceCount = data.length;

      console.log(`🏠 Internal sales summary: Rs ${totalAmount.toLocaleString()} from ${invoiceCount} invoices`);

      return {
        data: [{ totalAmount, invoiceCount }],
        error: null
      };
    } catch (error) {
      console.error('Exception in getInternalSalesData:', error);
      return {
        data: [],
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  }

  /**
   * Fetch the individual invoices that make up the internal achievement for a
   * period — used for the drill-down helper under "Internal Achievement".
   * Uses the same role/agency filter as getInternalSalesData so the list totals
   * to the same figure.
   */
  public async getInternalAchievementInvoices(
    user: User,
    startDate: string,
    endDate: string,
    agencyId?: string | null
  ): Promise<{
    data: Array<{ id: string; invoiceNumber: string | null; customerName: string; total: number; createdAt: string }>;
    error: string | null;
  }> {
    try {
      const rows = await fetchAllSupabaseRows<{
        id: string; invoice_number: string | null; customer_name: string | null; total: number | null; created_at: string | null;
      }>(() => {
        let query = supabase
          .from('invoices')
          .select('id, invoice_number, customer_name, total, created_at')
          .gte('created_at', startDate + 'T00:00:00')
          .lte('created_at', endDate + 'T23:59:59');

        if (agencyId) {
          query = query.eq('agency_id', agencyId);
        } else if (user.role === 'agent') {
          query = query.eq('created_by', user.id);
        } else if (user.role === 'agency') {
          query = query.eq('agency_id', user.agencyId);
        }

        return query;
      });

      const data = rows
        .map((r) => ({
          id: r.id,
          invoiceNumber: r.invoice_number,
          customerName: r.customer_name || 'Unknown',
          total: Number(r.total || 0),
          createdAt: r.created_at || '',
        }))
        .sort((a, b) => (b.createdAt.localeCompare(a.createdAt)));

      return { data, error: null };
    } catch (error) {
      return { data: [], error: error instanceof Error ? error.message : 'Unknown error' };
    }
  }

  /**
   * Compare external targets with internal sales achievements
   */
  public async getTargetVsAchievementComparison(
    user: User,
    userName: string,
    year: number,
    month?: number | null,
    agencyId?: string | null
  ): Promise<{
    data: Array<{
      period: string;
      externalTarget: number;
      internalAchievement: number;
      achievementPercentage: number;
      gap: number;
    }>;
    summary: {
      totalExternalTarget: number;
      totalInternalAchievement: number;
      overallAchievementPercentage: number;
      totalGap: number;
    };
    error: string | null;
  }> {
    try {
      // Superuser with no specific agency selected = aggregate ALL agencies.
      // In that case fetch every agency's external targets (no name filter) so
      // the external target figure sums across all agencies.
      const aggregateAllAgencies = user.role === 'superuser' && !agencyId;

      console.log('🔄 Starting target vs achievement comparison for:',
        aggregateAllAgencies ? 'ALL AGENCIES' : userName, 'year:', year, 'month:', month || 'all');

      // Fetch external targets
      const { data: externalTargets, error: externalError } = await this.getSalesTargets(
        aggregateAllAgencies ? { year } : { userName, agencyId, year }
      );

      if (externalError) {
        return {
          data: [],
          summary: {
            totalExternalTarget: 0,
            totalInternalAchievement: 0,
            overallAchievementPercentage: 0,
            totalGap: 0
          },
          error: `Error fetching external targets: ${externalError}`
        };
      }

      const targetsForPeriod = month
        ? externalTargets.filter(target => {
            const months = this.parseTargetMonths(target.target_months);
            return months.length === 0 || months.includes(month);
          })
        : externalTargets;

      if (month) {
        const startDate = monthStartDate(year, month);
        const endDate = monthEndDate(year, month);
        const { data: internalSales, error: internalError } = await this.getInternalSalesData(
          user,
          startDate,
          endDate,
          agencyId
        );

        if (internalError) {
          return {
            data: [],
            summary: {
              totalExternalTarget: 0,
              totalInternalAchievement: 0,
              overallAchievementPercentage: 0,
              totalGap: 0
            },
            error: internalError
          };
        }

        const totalExternalTarget = targetsForPeriod.reduce((sum, target) => {
          const targetMonths = this.parseTargetMonths(target.target_months);
          const targetMonthCount = targetMonths.length > 0 ? targetMonths.length : 12;
          const totalTargetAmount = target.adjusted_total_value || target.initial_total_value || 0;

          return sum + (totalTargetAmount / targetMonthCount);
        }, 0);
        const totalInternalAchievement = internalSales[0]?.totalAmount || 0;
        const overallAchievementPercentage = totalExternalTarget > 0 ? (totalInternalAchievement / totalExternalTarget) * 100 : 0;
        const totalGap = totalInternalAchievement - totalExternalTarget;
        const period = new Date(year, month - 1, 1).toLocaleString('default', { month: 'long', year: 'numeric' });

        return {
          data: [{
            period,
            externalTarget: totalExternalTarget,
            internalAchievement: totalInternalAchievement,
            achievementPercentage: overallAchievementPercentage,
            gap: totalGap
          }],
          summary: {
            totalExternalTarget,
            totalInternalAchievement,
            overallAchievementPercentage,
            totalGap
          },
          error: null
        };
      }

      // Process each external target and get corresponding internal sales
      const comparisonData = [];
      let totalExternalTarget = 0;
      let totalInternalAchievement = 0;

      for (const target of targetsForPeriod) {
        // Parse target months to get date range
        const months = this.parseTargetMonths(target.target_months);
        let startDate: string;
        let endDate: string;
        
        if (months.length === 0) {
          startDate = `${year}-01-01`;
          endDate = `${year}-12-31`;
        } else {
          const minMonth = Math.min(...months);
          const maxMonth = Math.max(...months);
          startDate = monthStartDate(year, minMonth);
          endDate = monthEndDate(year, maxMonth);
        }

        // Get internal sales for this period
        const { data: internalSales, error: internalError } = await this.getInternalSalesData(
          user,
          startDate,
          endDate,
          agencyId
        );

        if (internalError) {
          console.warn('Error fetching internal sales for period:', target.target_months, internalError);
          continue;
        }

        const externalTargetAmount = target.adjusted_total_value || target.initial_total_value || 0;
        const internalAchievementAmount = internalSales[0]?.totalAmount || 0;
        const achievementPercentage = externalTargetAmount > 0 ? (internalAchievementAmount / externalTargetAmount) * 100 : 0;
        const gap = internalAchievementAmount - externalTargetAmount;

        comparisonData.push({
          period: target.target_months || `${year}`,
          externalTarget: externalTargetAmount,
          internalAchievement: internalAchievementAmount,
          achievementPercentage,
          gap
        });

        totalExternalTarget += externalTargetAmount;
        totalInternalAchievement += internalAchievementAmount;
      }

      const overallAchievementPercentage = totalExternalTarget > 0 ? (totalInternalAchievement / totalExternalTarget) * 100 : 0;
      const totalGap = totalInternalAchievement - totalExternalTarget;

      console.log('🔄 Comparison complete:', {
        periods: comparisonData.length,
        totalTarget: totalExternalTarget,
        totalAchievement: totalInternalAchievement,
        overallPercentage: overallAchievementPercentage.toFixed(1)
      });

      return {
        data: comparisonData,
        summary: {
          totalExternalTarget,
          totalInternalAchievement,
          overallAchievementPercentage,
          totalGap
        },
        error: null
      };
    } catch (error) {
      console.error('Exception in getTargetVsAchievementComparison:', error);
      return {
        data: [],
        summary: {
          totalExternalTarget: 0,
          totalInternalAchievement: 0,
          overallAchievementPercentage: 0,
          totalGap: 0
        },
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  }

  /**
   * Test connection to external database
   */
  public async testConnection(): Promise<{
    success: boolean;
    message: string;
    stats?: {
      targetsCount: number;
      invoicesCount: number;
    };
  }> {
    try {
      if (!this.isAvailable()) {
        return {
          success: false,
          message: 'External data service not available.'
        };
      }

      // Test queries to both tables
      const [targetsResult, invoicesResult] = await Promise.all([
        externalSupabase.from('sales_targets').select('*', { count: 'exact', head: true }),
        externalSupabase.from('invoices').select('*', { count: 'exact', head: true })
      ]);

      if (targetsResult.error || invoicesResult.error) {
        return {
          success: false,
          message: `Connection test failed: ${targetsResult.error?.message || invoicesResult.error?.message}`
        };
      }

      return {
        success: true,
        message: 'External database connection successful',
        stats: {
          targetsCount: targetsResult.count || 0,
          invoicesCount: invoicesResult.count || 0
        }
      };
    } catch (error) {
      return {
        success: false,
        message: `Connection test failed: ${error instanceof Error ? error.message : 'Unknown error'}`
      };
    }
  }
}

// Export singleton instance
export const externalDataService = ExternalDataService.getInstance();
