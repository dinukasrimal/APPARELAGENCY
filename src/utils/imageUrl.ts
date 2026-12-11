/**
 * Smaller copies of photos held in Supabase Storage.
 *
 * Shop, rack and odometer photos are stored exactly as the phone camera took
 * them -- a median of 1.25 MB each. A list that shows them as 48-pixel
 * thumbnails was downloading the full file for every card, so 60 customers
 * cost ~75 MB. Supabase can resize on the way out: the same photo at thumbnail
 * size is ~3 KB.
 *
 * Anything that is not a public Supabase Storage URL -- an inline data: image,
 * an external link, a local blob -- is returned untouched, so this is always
 * safe to call.
 */
const PUBLIC_OBJECT = '/storage/v1/object/public/';
const RENDER_IMAGE = '/storage/v1/render/image/public/';

export interface ImageSize {
  /** Width in CSS pixels; doubled for sharp display on phone screens. */
  width: number;
  /** Height in CSS pixels; omit to keep the aspect ratio. */
  height?: number;
  /** JPEG quality 20-100. */
  quality?: number;
}

export function resizedImageUrl(url: string | null | undefined, size: ImageSize): string | undefined {
  if (!url) return undefined;
  if (!url.includes(PUBLIC_OBJECT)) return url;

  const [base, existingQuery] = url.split('?');
  const params = new URLSearchParams(existingQuery || '');
  // 2x so thumbnails stay crisp on high-density phone screens.
  params.set('width', String(Math.round(size.width * 2)));
  if (size.height) {
    params.set('height', String(Math.round(size.height * 2)));
    params.set('resize', 'cover');
  } else {
    params.set('resize', 'contain');
  }
  params.set('quality', String(size.quality ?? 70));
  return `${base.replace(PUBLIC_OBJECT, RENDER_IMAGE)}?${params.toString()}`;
}

/** A square thumbnail, for list rows and cards. */
export const thumbnailUrl = (url: string | null | undefined, px = 48) =>
  resizedImageUrl(url, { width: px, height: px, quality: 60 });

/**
 * A full-screen viewing copy: plenty for reading a shop sign or an odometer,
 * at a fraction of the original's size. The original stays in storage.
 */
export const viewerImageUrl = (url: string | null | undefined) =>
  resizedImageUrl(url, { width: 640, quality: 80 });
