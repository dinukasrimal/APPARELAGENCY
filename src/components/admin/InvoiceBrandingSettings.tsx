import { useEffect, useRef, useState } from 'react';
import { User } from '@/types/auth';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Slider } from '@/components/ui/slider';
import { Textarea } from '@/components/ui/textarea';
import { ShieldAlert, Save, Loader2, ImageUp, Trash2, FileText } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { useAccess } from '@/hooks/useAccess';
import companyLogo from '../../../assets/icon.png';
import {
  InvoiceBranding,
  loadInvoiceBranding,
  saveInvoiceBranding,
  uploadBrandingLogo,
  logoToText,
} from '@/services/invoice-branding.service';

interface Props {
  user: User;
}

const MAX_LOGO_BYTES = 2 * 1024 * 1024;
const errMsg = (e: unknown) => (e as { message?: string })?.message || 'Please try again.';

/**
 * The company header on ordinary invoices: name, address, contact details and
 * logo. The .txt invoice for the dot-matrix printer gets the logo as plain
 * black text art, adjustable here until it prints cleanly.
 */
const InvoiceBrandingSettings = ({ user }: Props) => {
  const { toast } = useToast();
  const access = useAccess(user);
  const canManage = access.can('invoice_branding.manage');

  const [brand, setBrand] = useState<InvoiceBranding | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  // Text-art controls. Not stored: they only shape logoText, which is.
  const [textWidth, setTextWidth] = useState(32);
  const [darkness, setDarkness] = useState(128);
  const [printTextLogo, setPrintTextLogo] = useState(true);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!canManage) return;
    void loadInvoiceBranding(true).then((b) => {
      setBrand(b);
      setPrintTextLogo(!!b.logoText || !b.logoUrl);
    });
  }, [canManage]);

  // Redraw the text logo whenever the image or its controls change.
  const logoUrl = brand?.logoUrl ?? '';
  useEffect(() => {
    if (!logoUrl || !printTextLogo) return;
    let alive = true;
    const t = setTimeout(() => {
      logoToText(logoUrl, textWidth, darkness)
        .then((art) => { if (alive) setBrand((b) => (b ? { ...b, logoText: art } : b)); })
        .catch((e) => toast({ title: 'Could not turn the logo into text', description: errMsg(e), variant: 'destructive' }));
    }, 150);
    return () => { alive = false; clearTimeout(t); };
  }, [logoUrl, textWidth, darkness, printTextLogo, toast]);

  if (!canManage) {
    return (
      <div className="p-4">
        <Card className="border-amber-300 bg-amber-50">
          <CardContent className="flex items-start gap-3 py-8 text-sm text-amber-900">
            <ShieldAlert className="mt-0.5 h-5 w-5" />
            <p>You cannot change the invoice header. Ask head office for the &ldquo;Change the invoice header&rdquo; permission.</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (!brand) {
    return (
      <div className="flex items-center gap-2 p-8 text-slate-500">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading…
      </div>
    );
  }

  const set = (patch: Partial<InvoiceBranding>) => setBrand((b) => (b ? { ...b, ...patch } : b));

  const onPickLogo = async (file: File | undefined) => {
    if (!file) return;
    if (file.type !== 'image/png') {
      toast({ title: 'Choose a PNG file', description: 'The logo must be a .png image.', variant: 'destructive' });
      return;
    }
    if (file.size > MAX_LOGO_BYTES) {
      toast({ title: 'Logo too large', description: 'Use a PNG under 2 MB.', variant: 'destructive' });
      return;
    }
    setUploading(true);
    try {
      const url = await uploadBrandingLogo(file);
      set({ logoUrl: url });
      toast({ title: 'Logo uploaded', description: 'Check the previews, then save.' });
    } catch (e) {
      toast({ title: 'Could not upload the logo', description: errMsg(e), variant: 'destructive' });
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const onSave = async () => {
    if (!brand.companyName.trim()) {
      toast({ title: 'Enter the company name', variant: 'destructive' });
      return;
    }
    setSaving(true);
    try {
      await saveInvoiceBranding({ ...brand, logoText: printTextLogo ? brand.logoText : '' }, user.id);
      toast({ title: 'Invoice header saved', description: 'New invoices and prints use it from now on.' });
    } catch (e) {
      toast({ title: 'Could not save', description: errMsg(e), variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  const textHeader = [
    ...(printTextLogo && brand.logoText ? [brand.logoText, ''] : []),
    brand.companyName.toUpperCase(),
    brand.address.replace(/\s*\n\s*/g, ', '),
    [brand.phone && `Tel: ${brand.phone}`, brand.email && `Email: ${brand.email}`].filter(Boolean).join('  '),
    brand.website,
  ].filter((l) => l !== undefined).join('\n');

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4">
      <div>
        <h1 className="text-xl font-semibold">Invoice Header</h1>
        <p className="text-sm text-slate-500">
          Printed at the top of ordinary invoices, sales orders and price lists. Tax invoices use
          the registered details in VAT Settings instead.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Company details</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Label>Company name</Label>
            <Input value={brand.companyName} onChange={(e) => set({ companyName: e.target.value })} />
          </div>
          <div className="sm:col-span-2">
            <Label>Address</Label>
            <Textarea rows={2} value={brand.address} onChange={(e) => set({ address: e.target.value })} />
          </div>
          <div>
            <Label>Phone</Label>
            <Input value={brand.phone} onChange={(e) => set({ phone: e.target.value })} />
          </div>
          <div>
            <Label>Email</Label>
            <Input value={brand.email} onChange={(e) => set({ email: e.target.value })} />
          </div>
          <div className="sm:col-span-2">
            <Label>Website</Label>
            <Input value={brand.website} onChange={(e) => set({ website: e.target.value })} />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Logo</CardTitle>
          <CardDescription>
            A PNG file. A plain black logo on a white or transparent background works best, because
            the .txt invoice can only print it as black characters.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex h-20 w-20 items-center justify-center rounded border bg-white">
              <img src={brand.logoUrl || companyLogo} alt="Logo" className="max-h-16 max-w-16" />
            </div>
            <div className="flex flex-wrap gap-2">
              <input
                ref={fileRef}
                type="file"
                accept="image/png"
                className="hidden"
                onChange={(e) => void onPickLogo(e.target.files?.[0])}
              />
              <Button variant="outline" disabled={uploading} onClick={() => fileRef.current?.click()}>
                {uploading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ImageUp className="mr-2 h-4 w-4" />}
                Upload PNG
              </Button>
              {brand.logoUrl && (
                <Button variant="ghost" onClick={() => set({ logoUrl: '', logoText: '' })}>
                  <Trash2 className="mr-2 h-4 w-4" /> Use the built-in logo
                </Button>
              )}
            </div>
          </div>
          {!brand.logoUrl && (
            <p className="text-xs text-slate-500">
              No logo uploaded: the PDF uses the app&rsquo;s built-in logo, and the .txt invoice prints no logo.
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <FileText className="h-4 w-4" /> On the .txt invoice
          </CardTitle>
          <CardDescription>
            The dot-matrix text file prints the logo as plain black <code>#</code> characters.
            Adjust until it looks right below.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between rounded-lg border p-3">
            <Label>Print the logo on the .txt invoice</Label>
            <Switch
              checked={printTextLogo}
              disabled={!brand.logoUrl}
              onCheckedChange={(v) => { setPrintTextLogo(v); if (!v) set({ logoText: '' }); }}
            />
          </div>
          {brand.logoUrl && printTextLogo && (
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label>Width: {textWidth} characters</Label>
                <Slider className="mt-3" min={16} max={60} step={2} value={[textWidth]} onValueChange={([v]) => setTextWidth(v)} />
              </div>
              <div>
                <Label>Darkness cut-off: {darkness}</Label>
                <Slider className="mt-3" min={40} max={230} step={5} value={[darkness]} onValueChange={([v]) => setDarkness(v)} />
                <p className="mt-1 text-xs text-slate-500">Higher prints more of the grey parts as black.</p>
              </div>
            </div>
          )}
          <div>
            <p className="mb-1 text-xs uppercase text-slate-500">Preview of the top of the .txt invoice</p>
            <pre className="overflow-x-auto rounded border bg-white p-3 text-center font-mono text-[10px] leading-[1.1] text-black">
              {textHeader}
            </pre>
          </div>
        </CardContent>
      </Card>

      <div className="flex justify-end">
        <Button onClick={() => void onSave()} disabled={saving || uploading}>
          {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
          Save
        </Button>
      </div>
    </div>
  );
};

export default InvoiceBrandingSettings;
