import { useRef, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Download, Upload, AlertTriangle } from 'lucide-react';
import { clearProductVisibilityCache } from '@/utils/productVisibility';

interface PriceListImportExportProps {
  onImported?: () => void;
}

interface ProductRow {
  id: string;
  name: string;
  category: string | null;
  sub_category: string | null;
  billing_price: number | null;
  selling_price: number | null;
}

interface PriceChange {
  id: string;
  name: string;
  oldBilling: number;
  newBilling: number;
  oldSelling: number;
  newSelling: number;
}

interface ParseResult {
  changes: PriceChange[];
  unchanged: number;
  unknownIds: string[];
  badRows: string[];
}

const HEADERS = ['Product ID', 'Product Name', 'Category', 'Sub Category', 'Billing Price', 'Selling Price'];

/**
 * Splits one CSV line, respecting quotes and doubled quotes inside them, so a
 * product name containing a comma survives the round trip.
 */
const splitLine = (line: string, delimiter: string): string[] => {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') { current += '"'; i++; }
      else inQuotes = !inQuotes;
    } else if (char === delimiter && !inQuotes) {
      cells.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  cells.push(current);
  return cells.map(cell => cell.trim());
};

/**
 * Excel writes a price back as "1,250.00", or "1.250,00" on a machine set to a
 * European locale. Read both rather than silently turning 1,250 into 1.
 */
const parsePrice = (raw: string): number | null => {
  const text = (raw || '').replace(/["\s]/g, '').replace(/LKR/i, '');
  if (!text) return null;

  const hasComma = text.includes(',');
  const hasDot = text.includes('.');
  let normalised = text;

  if (hasComma && hasDot) {
    // Whichever comes last is the decimal separator.
    normalised = text.lastIndexOf(',') > text.lastIndexOf('.')
      ? text.replace(/\./g, '').replace(',', '.')
      : text.replace(/,/g, '');
  } else if (hasComma) {
    const [, decimals] = text.split(',');
    normalised = decimals && decimals.length <= 2 ? text.replace(',', '.') : text.replace(/,/g, '');
  }

  const value = Number(normalised);
  return Number.isFinite(value) && value >= 0 ? value : null;
};

const money = (value: number) => value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Bulk price maintenance for head office.
 *
 * Export every product with its two prices, change them in Excel, import the
 * file back. Only the two price columns are read on the way in: nothing is
 * created, renamed or deleted by an import, so a stray edit elsewhere in the
 * sheet cannot damage the catalogue.
 */
const PriceListImportExport = ({ onImported }: PriceListImportExportProps) => {
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<ParseResult | null>(null);
  const [fileName, setFileName] = useState('');

  const fetchAllProducts = async (): Promise<ProductRow[]> => {
    const rows: ProductRow[] = [];
    const pageSize = 1000;
    for (let from = 0; ; from += pageSize) {
      const { data, error } = await supabase
        .from('products')
        .select('id, name, category, sub_category, billing_price, selling_price')
        .order('category')
        .order('sub_category')
        .order('name')
        .range(from, from + pageSize - 1);

      if (error) throw error;
      rows.push(...((data || []) as ProductRow[]));
      if (!data || data.length < pageSize) break;
    }
    return rows;
  };

  const handleExport = async () => {
    setBusy(true);
    try {
      const products = await fetchAllProducts();

      const lines = [HEADERS, ...products.map(product => [
        product.id,
        product.name,
        product.category || '',
        product.sub_category || '',
        String(product.billing_price ?? 0),
        String(product.selling_price ?? 0),
      ])];

      const csv = lines
        .map(row => row.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(','))
        .join('\r\n');

      // The BOM is what makes Excel read it as UTF-8 rather than mangling it.
      const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `price-list-${new Date().toISOString().slice(0, 10)}.csv`;
      link.click();
      window.URL.revokeObjectURL(url);

      toast({
        title: `${products.length} products exported`,
        description: 'Change the price columns in Excel, save as CSV, then import it back.',
      });
    } catch (error) {
      toast({
        title: 'Export failed',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleFileChosen = async (file: File) => {
    setBusy(true);
    try {
      const text = (await file.text()).replace(/^\uFEFF/, '');
      const lines = text.split(/\r?\n/).filter(line => line.trim().length > 0);
      if (lines.length < 2) throw new Error('That file has no rows in it.');

      // Excel on a European locale writes semicolons; some exports use tabs.
      const header = lines[0];
      const delimiter = [',', ';', '\t']
        .map(candidate => ({ candidate, count: splitLine(header, candidate).length }))
        .sort((a, b) => b.count - a.count)[0].candidate;

      const headerCells = splitLine(header, delimiter).map(cell => cell.toLowerCase());
      const columnOf = (label: string) => headerCells.findIndex(cell => cell === label.toLowerCase());
      const idIndex = columnOf('Product ID');
      const billingIndex = columnOf('Billing Price');
      const sellingIndex = columnOf('Selling Price');

      if (idIndex < 0 || billingIndex < 0 || sellingIndex < 0) {
        throw new Error('Missing a "Product ID", "Billing Price" or "Selling Price" column. Export a fresh file and edit that.');
      }

      const products = await fetchAllProducts();
      const byId = new Map(products.map(product => [product.id, product]));

      const changes: PriceChange[] = [];
      const unknownIds: string[] = [];
      const badRows: string[] = [];
      const seen = new Set<string>();
      let unchanged = 0;

      lines.slice(1).forEach((line, index) => {
        const cells = splitLine(line, delimiter);
        const id = (cells[idIndex] || '').trim();
        if (!id) return;

        const product = byId.get(id);
        if (!product) { unknownIds.push(id); return; }
        // A duplicated row would otherwise be applied twice over.
        if (seen.has(id)) { badRows.push(`Row ${index + 2}: ${product.name} appears more than once`); return; }
        seen.add(id);

        const newBilling = parsePrice(cells[billingIndex]);
        const newSelling = parsePrice(cells[sellingIndex]);
        if (newBilling === null || newSelling === null) {
          badRows.push(`Row ${index + 2}: ${product.name} has a price that isn't a number`);
          return;
        }

        const oldBilling = Number(product.billing_price ?? 0);
        const oldSelling = Number(product.selling_price ?? 0);
        if (oldBilling === newBilling && oldSelling === newSelling) { unchanged++; return; }

        changes.push({ id, name: product.name, oldBilling, newBilling, oldSelling, newSelling });
      });

      setFileName(file.name);
      setPreview({ changes, unchanged, unknownIds, badRows });
    } catch (error) {
      toast({
        title: 'Could not read that file',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const applyChanges = async () => {
    if (!preview?.changes.length) return;
    setBusy(true);
    try {
      let applied = 0;
      const failures: string[] = [];

      // One statement per product: a price is two columns on one row, and a
      // partial failure should name the product rather than abort the lot.
      for (const change of preview.changes) {
        const { error } = await supabase
          .from('products')
          .update({ billing_price: change.newBilling, selling_price: change.newSelling })
          .eq('id', change.id);

        if (error) failures.push(`${change.name}: ${error.message}`);
        else applied++;
      }

      clearProductVisibilityCache();
      setPreview(null);
      onImported?.();

      toast({
        title: `${applied} prices updated`,
        description: failures.length
          ? `${failures.length} could not be saved: ${failures.slice(0, 3).join('; ')}`
          : 'The new prices are live for every agency.',
        variant: failures.length ? 'destructive' : undefined,
      });
    } catch (error) {
      toast({
        title: 'Update failed',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Card className="border-dashed">
        <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm font-semibold">Price list</p>
            <p className="text-xs text-muted-foreground">
              Export every product, change the prices in Excel, and import the file back.
            </p>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void handleExport()}>
              <Download className="mr-2 h-4 w-4" />
              Export
            </Button>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => fileInputRef.current?.click()}>
              <Upload className="mr-2 h-4 w-4" />
              Import
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void handleFileChosen(file);
              }}
            />
          </div>
        </CardContent>
      </Card>

      <Dialog open={!!preview} onOpenChange={(open) => !open && setPreview(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {preview?.changes.length
                ? `${preview.changes.length} price${preview.changes.length === 1 ? '' : 's'} will change`
                : 'Nothing to change'}
            </DialogTitle>
            <DialogDescription>
              From {fileName}. Nothing is saved until you confirm, and only the two price columns are read —
              names, categories and everything else are left exactly as they are.
            </DialogDescription>
          </DialogHeader>

          {preview && (
            <div className="space-y-3">
              {preview.changes.length > 0 && (
                <div className="max-h-72 overflow-y-auto rounded-md border">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 bg-gray-50 text-xs uppercase text-muted-foreground">
                      <tr>
                        <th className="p-2 text-left">Product</th>
                        <th className="p-2 text-right">Billing</th>
                        <th className="p-2 text-right">Selling</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.changes.map(change => (
                        <tr key={change.id} className="border-t">
                          <td className="p-2">{change.name}</td>
                          <td className="p-2 text-right">
                            {change.oldBilling === change.newBilling ? (
                              <span className="text-muted-foreground">{money(change.newBilling)}</span>
                            ) : (
                              <>
                                <span className="text-muted-foreground line-through">{money(change.oldBilling)}</span>
                                <span className="ml-2 font-medium">{money(change.newBilling)}</span>
                              </>
                            )}
                          </td>
                          <td className="p-2 text-right">
                            {change.oldSelling === change.newSelling ? (
                              <span className="text-muted-foreground">{money(change.newSelling)}</span>
                            ) : (
                              <>
                                <span className="text-muted-foreground line-through">{money(change.oldSelling)}</span>
                                <span className="ml-2 font-medium">{money(change.newSelling)}</span>
                              </>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="space-y-1 text-xs text-muted-foreground">
                <p>{preview.unchanged} product{preview.unchanged === 1 ? '' : 's'} left untouched.</p>
                {preview.unknownIds.length > 0 && (
                  <p className="flex items-start gap-1 text-amber-700">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    {preview.unknownIds.length} row{preview.unknownIds.length === 1 ? '' : 's'} skipped — no product
                    with that ID. Rows added by hand are ignored; new products have to be created in the app.
                  </p>
                )}
                {preview.badRows.length > 0 && (
                  <div className="text-red-700">
                    {preview.badRows.slice(0, 5).map(row => <p key={row}>{row}</p>)}
                    {preview.badRows.length > 5 && <p>…and {preview.badRows.length - 5} more</p>}
                  </div>
                )}
              </div>
            </div>
          )}

          <DialogFooter>
            <Button variant="ghost" onClick={() => setPreview(null)}>Cancel</Button>
            <Button disabled={busy || !preview?.changes.length} onClick={() => void applyChanges()}>
              {busy ? 'Saving…' : `Update ${preview?.changes.length ?? 0} prices`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};

export default PriceListImportExport;
