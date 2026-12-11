import { supabase } from '@/integrations/supabase/client';

/**
 * The company header printed on ordinary invoices, sales orders and purchase
 * orders. Tax invoices print the VAT-registered details instead.
 */
export interface InvoiceBranding {
  companyName: string;
  address: string;
  phone: string;
  email: string;
  website: string;
  /** Public URL of the uploaded logo; empty means the app's built-in logo. */
  logoUrl: string;
  /** The logo as plain black text art for the .txt invoice; empty for none. */
  logoText: string;
}

/** What was printed before this was configurable, used until settings load. */
export const DEFAULT_BRANDING: InvoiceBranding = {
  companyName: 'DAG Clothing Pvt Ltd',
  address: 'Dag clothing Pvt Ltd Kandamuduna Thalalla Matara',
  phone: '0412259525',
  email: 'order@dag-apparel.com',
  website: 'www.dag.lk',
  logoUrl: '',
  logoText: '',
};

// Printing happens many times a day; the header changes rarely.
const CACHE_MS = 5 * 60 * 1000;
let cached: { at: number; value: InvoiceBranding } | null = null;

const s = (v: unknown) => (typeof v === 'string' ? v : '');

/**
 * The current header. Never throws: if it cannot be read (offline), the last
 * known header, or failing that the original one, is used so printing still works.
 */
export async function loadInvoiceBranding(fresh = false): Promise<InvoiceBranding> {
  if (!fresh && cached && Date.now() - cached.at < CACHE_MS) return cached.value;
  try {
    const { data, error } = await supabase
      .from('invoice_branding' as never)
      .select('company_name, address, phone, email, website, logo_url, logo_text')
      .maybeSingle();
    if (error || !data) return cached?.value ?? DEFAULT_BRANDING;
    const r = data as Record<string, unknown>;
    const value: InvoiceBranding = {
      companyName: s(r.company_name) || DEFAULT_BRANDING.companyName,
      address: s(r.address),
      phone: s(r.phone),
      email: s(r.email),
      website: s(r.website),
      logoUrl: s(r.logo_url),
      logoText: s(r.logo_text),
    };
    cached = { at: Date.now(), value };
    return value;
  } catch {
    return cached?.value ?? DEFAULT_BRANDING;
  }
}

export async function saveInvoiceBranding(b: InvoiceBranding, userId: string): Promise<void> {
  const { data, error } = await supabase
    .from('invoice_branding' as never)
    .update({
      company_name: b.companyName.trim(),
      address: b.address.trim() || null,
      phone: b.phone.trim() || null,
      email: b.email.trim() || null,
      website: b.website.trim() || null,
      logo_url: b.logoUrl || null,
      logo_text: b.logoText || null,
      updated_at: new Date().toISOString(),
      updated_by: userId,
    } as never)
    .eq('id' as never, true as never)
    .select('id');
  if (error) throw error;
  if (!data || (data as unknown[]).length === 0) {
    throw new Error('You are not allowed to change the invoice header.');
  }
  cached = { at: Date.now(), value: b };
}

/** Store a logo PNG and return its public URL. */
export async function uploadBrandingLogo(file: File): Promise<string> {
  const path = `branding/logo-${Date.now()}.png`;
  const { error } = await supabase.storage
    .from('assets')
    .upload(path, file, { contentType: 'image/png', upsert: false });
  if (error) throw error;
  return supabase.storage.from('assets').getPublicUrl(path).data.publicUrl;
}

/**
 * Turn a logo into plain black text art for a dot-matrix printer.
 *
 * Every pixel darker than `threshold` (0-255) becomes `#`, everything else a
 * space; transparency counts as white paper. Printer characters are about
 * twice as tall as they are wide, so the height is halved to keep the shape.
 * Blank rows above and below are trimmed.
 */
export async function logoToText(
  src: string | Blob,
  widthChars = 32,
  threshold = 128,
): Promise<string> {
  const url = typeof src === 'string' ? src : URL.createObjectURL(src);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.crossOrigin = 'anonymous';
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('The logo could not be read as an image.'));
      el.src = url;
    });
    const w = Math.max(8, Math.min(76, Math.round(widthChars)));
    const h = Math.max(1, Math.round((img.naturalHeight / img.naturalWidth) * w * 0.5));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('This device cannot process images.');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const px = ctx.getImageData(0, 0, w, h).data;
    const rows: string[] = [];
    for (let y = 0; y < h; y++) {
      let row = '';
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
        row += lum < threshold ? '#' : ' ';
      }
      rows.push(row.trimEnd());
    }
    while (rows.length && rows[0] === '') rows.shift();
    while (rows.length && rows[rows.length - 1] === '') rows.pop();
    return rows.join('\n');
  } finally {
    if (typeof src !== 'string') URL.revokeObjectURL(url);
  }
}
