import { useCallback, useEffect, useRef, useState } from 'react';
import { User } from '@/types/auth';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Loader2, Upload, FileCheck2, AlertTriangle, ShieldAlert, ExternalLink } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { useAccess } from '@/hooks/useAccess';
import { uploadFile } from '@/utils/storage';
import {
  CustomerVatDetails,
  loadCustomerVat,
  saveCustomerVat,
  missingCustomerDetails,
} from '@/services/vat.service';

interface Props {
  user: User;
  customer: { id: string; name: string; address?: string | null; phone?: string | null } | null;
  open: boolean;
  onClose: () => void;
  onSaved?: () => void;
}

const BUCKET = 'assets';

const blank = (customerId: string, name: string, address: string, phone: string): CustomerVatDetails => ({
  customerId,
  isActive: true,
  // Pre-filled from what is already known, because the registered name is
  // usually the shop name and retyping it is how typos reach a tax document.
  registeredName: name,
  vatRegistrationNumber: '',
  businessRegistrationNumber: '',
  billingAddress: address,
  contactPhone: phone || null,
  contactEmail: null,
  vatCertificateUrl: null,
  vatCertificatePath: null,
  brCertificateUrl: null,
  brCertificatePath: null,
  notes: null,
  registeredAt: '',
});

/**
 * Registering a customer for VAT.
 *
 * Captures the legal identity a tax invoice has to be addressed to, which is
 * frequently not the shop name the rep uses, plus the two certificates that
 * evidence it.
 */
const VatRegistrationDialog = ({ user, customer, open, onClose, onSaved }: Props) => {
  const { toast } = useToast();
  const access = useAccess(user);
  const canRegister = access.can('vat.register_customer');

  const [details, setDetails] = useState<CustomerVatDetails | null>(null);
  const [existing, setExisting] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState<'vat' | 'br' | null>(null);

  // Keyed on the id, not the object: the parent builds a fresh `customer`
  // object on every render, and reloading on each one reset the form to blank
  // -- which is what threw away a certificate a moment after it was attached.
  const customerId = customer?.id;
  const customerRef = useRef(customer);
  customerRef.current = customer;

  const load = useCallback(async () => {
    const customer = customerRef.current;
    if (!customer) return;
    setLoading(true);
    try {
      const found = await loadCustomerVat(customer.id);
      setExisting(found !== null);
      setDetails(
        found ??
          blank(customer.id, customer.name, customer.address ?? '', customer.phone ?? ''),
      );
    } catch (error) {
      toast({
        title: 'Could not load the VAT details',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const upload = async (which: 'vat' | 'br', file: File) => {
    if (!details || !customer) return;
    setUploading(which);
    try {
      // Keep the extension, so the file opens as a PDF or image when viewed.
      const extension = file.name.includes('.') ? file.name.split('.').pop()!.toLowerCase() : '';
      const fileName = `${which}-${Date.now()}${extension ? `.${extension}` : ''}`;
      const path = `vat-certificates/${customer.id}/${fileName}`;
      const result = await uploadFile({
        bucket: BUCKET,
        path: `vat-certificates/${customer.id}`,
        file,
        fileName,
      });
      if (!result.success || !result.url) throw new Error(result.error ?? 'Upload failed');

      // Functional update: whatever was typed while the file was uploading
      // must survive, so merge into the current form rather than the one
      // captured when the upload started.
      setDetails((prev) => {
        if (!prev) return prev;
        return which === 'vat'
          ? { ...prev, vatCertificateUrl: result.url!, vatCertificatePath: path }
          : { ...prev, brCertificateUrl: result.url!, brCertificatePath: path };
      });
      toast({ title: which === 'vat' ? 'VAT certificate attached' : 'BR certificate attached' });
    } catch (error) {
      toast({
        title: 'Could not attach the file',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setUploading(null);
    }
  };

  const save = async () => {
    if (!details) return;
    const missing = missingCustomerDetails(details);
    if (missing.length > 0) {
      toast({
        title: 'Not complete yet',
        description: `Still needed: ${missing.join(', ')}.`,
        variant: 'destructive',
      });
      return;
    }
    setSaving(true);
    try {
      await saveCustomerVat(details, user.id);
      toast({
        title: existing ? 'VAT details updated' : 'Registered as a VAT customer',
        description: 'Tax invoices will now be issued to this customer.',
      });
      onSaved?.();
      onClose();
    } catch (error) {
      toast({
        title: 'Could not save',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setSaving(false);
    }
  };

  if (!customer) return null;

  const missing = details ? missingCustomerDetails(details) : [];
  const set = (patch: Partial<CustomerVatDetails>) =>
    setDetails((prev) => (prev ? { ...prev, ...patch } : prev));

  const fileRow = (
    which: 'vat' | 'br',
    label: string,
    url: string | null,
  ) => (
    <div className="rounded-lg border p-3">
      <Label className="text-xs uppercase text-slate-500">{label} *</Label>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {url ? (
          <>
            <Badge variant="outline" className="border-emerald-400 text-emerald-800">
              <FileCheck2 className="mr-1 h-3 w-3" /> attached
            </Badge>
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-sm text-blue-700 underline"
            >
              view <ExternalLink className="h-3 w-3" />
            </a>
          </>
        ) : (
          <span className="text-sm text-slate-500">nothing attached yet</span>
        )}
        <label className="ml-auto">
          <input
            type="file"
            className="hidden"
            accept="image/*,application/pdf"
            disabled={!canRegister || uploading !== null}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void upload(which, file);
              e.target.value = '';
            }}
          />
          <Button type="button" variant="outline" size="sm" asChild disabled={!canRegister}>
            <span>
              {uploading === which ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Upload className="mr-2 h-4 w-4" />
              )}
              {url ? 'Replace' : 'Attach'}
            </span>
          </Button>
        </label>
      </div>
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-auto">
        <DialogHeader>
          <DialogTitle>
            {existing ? 'VAT details' : 'Register as a VAT customer'} — {customer.name}
          </DialogTitle>
          <DialogDescription>
            These are the details a tax invoice is addressed to. They are copied onto each invoice
            as it is issued, so later corrections do not change invoices already given out.
          </DialogDescription>
        </DialogHeader>

        {!canRegister && (
          <div className="flex items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            <ShieldAlert className="mt-0.5 h-4 w-4" />
            <p>
              You can see these details but not change them. Registering a VAT customer needs the
              &ldquo;Register a VAT customer&rdquo; permission.
            </p>
          </div>
        )}

        {loading || !details ? (
          <div className="flex items-center gap-2 py-8 text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading…
          </div>
        ) : (
          <div className="space-y-4">
            {existing && (
              <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
                <div>
                  <Label>Issue tax invoices to this customer</Label>
                  <p className="mt-1 text-xs text-slate-500">
                    Switch off if they de-register. The record is kept either way.
                  </p>
                </div>
                <Switch
                  checked={details.isActive}
                  disabled={!canRegister}
                  onCheckedChange={(v) => set({ isActive: v })}
                />
              </div>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <Label>Registered name *</Label>
                <Input
                  value={details.registeredName}
                  disabled={!canRegister}
                  onChange={(e) => set({ registeredName: e.target.value })}
                  placeholder="the legal name on the VAT certificate"
                />
                <p className="mt-1 text-xs text-slate-500">
                  Often not the shop name. Must match the certificate.
                </p>
              </div>
              <div>
                <Label>VAT registration number *</Label>
                <Input
                  value={details.vatRegistrationNumber}
                  disabled={!canRegister}
                  onChange={(e) => set({ vatRegistrationNumber: e.target.value })}
                />
              </div>
              <div>
                <Label>Business registration (BR) number *</Label>
                <Input
                  value={details.businessRegistrationNumber}
                  disabled={!canRegister}
                  onChange={(e) => set({ businessRegistrationNumber: e.target.value })}
                />
              </div>
              <div className="sm:col-span-2">
                <Label>Billing address *</Label>
                <Textarea
                  rows={2}
                  value={details.billingAddress}
                  disabled={!canRegister}
                  onChange={(e) => set({ billingAddress: e.target.value })}
                />
              </div>
              <div>
                <Label>Contact phone</Label>
                <Input
                  value={details.contactPhone ?? ''}
                  disabled={!canRegister}
                  onChange={(e) => set({ contactPhone: e.target.value || null })}
                />
              </div>
              <div>
                <Label>Contact email</Label>
                <Input
                  value={details.contactEmail ?? ''}
                  disabled={!canRegister}
                  onChange={(e) => set({ contactEmail: e.target.value || null })}
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              {fileRow('vat', 'VAT certificate', details.vatCertificateUrl)}
              {fileRow('br', 'BR certificate', details.brCertificateUrl)}
            </div>

            <div>
              <Label>Notes</Label>
              <Textarea
                rows={2}
                value={details.notes ?? ''}
                disabled={!canRegister}
                onChange={(e) => set({ notes: e.target.value || null })}
              />
            </div>

            {missing.length > 0 && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                <p className="flex items-center gap-2 font-medium">
                  <AlertTriangle className="h-4 w-4" /> Not complete yet
                </p>
                <ul className="mt-1 list-inside list-disc">
                  {missing.map((m) => (
                    <li key={m}>Missing {m}</li>
                  ))}
                </ul>
                <p className="mt-1 text-xs">
                  A tax invoice cannot be issued to this customer until all of these are here.
                </p>
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          {canRegister && (
            <Button onClick={() => void save()} disabled={saving || loading || missing.length > 0}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {existing ? 'Save details' : 'Register as VAT customer'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default VatRegistrationDialog;
