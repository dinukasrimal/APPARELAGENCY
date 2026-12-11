import { useCallback, useRef, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { base64ToBlob, uploadFile } from '@/utils/storage';
import { User } from '@/types/auth';
import { ShopPresenceAnswer, ShopPresenceDialogProps } from '@/components/visits/ShopPresenceDialog';

export type ShopPresenceDocument =
  | 'sales_order' | 'non_productive_visit' | 'collection' | 'delivery';

export interface ShopPresenceSaveInput {
  documentType: ShopPresenceDocument;
  /**
   * The agency the work belongs to. Needed because a superuser or an area
   * manager works in a chosen agency rather than their own; their own profile
   * carries no agency at all.
   */
  agencyId?: string | null;
  documentId?: string | null;
  customerId?: string | null;
  customerName?: string | null;
  latitude?: number | null;
  longitude?: number | null;
}

const BUCKET = 'customer-photos';

/**
 * The "are you at the shop?" check.
 *
 * Asking and saving are deliberately two steps. The question is put before the
 * work is written, so nobody answers it after the fact; the photo is uploaded
 * and the row written afterwards, once the order or collection has an id. If
 * the work itself fails, no photo and no row are left behind.
 *
 * Saving never throws. A lost upload must not undo a sales order that is
 * already in the database — the caller is told so it can warn, and the work
 * stands.
 */
export const useShopPresence = (user: User) => {
  const [open, setOpen] = useState(false);
  const [customerName, setCustomerName] = useState<string | null>(null);
  const [what, setWhat] = useState('this visit');
  const resolver = useRef<((answer: ShopPresenceAnswer | null) => void) | null>(null);

  const settle = useCallback((answer: ShopPresenceAnswer | null) => {
    setOpen(false);
    const resolve = resolver.current;
    resolver.current = null;
    resolve?.(answer);
  }, []);

  /**
   * Opens the question. Resolves with the answer, or null if the person backed
   * out — in which case the caller should abandon the submission.
   */
  const ask = useCallback((options: { customerName?: string | null; what: string }) => {
    setCustomerName(options.customerName ?? null);
    setWhat(options.what);
    setOpen(true);
    return new Promise<ShopPresenceAnswer | null>(resolve => { resolver.current = resolve; });
  }, []);

  const save = useCallback(async (
    answer: ShopPresenceAnswer,
    input: ShopPresenceSaveInput,
  ): Promise<{ saved: boolean; error?: string }> => {
    try {
      const agencyId = input.agencyId ?? user.agencyId;
      if (!agencyId) {
        return { saved: false, error: 'No agency to record this shop check against' };
      }

      let rackPhoto: string | null = null;
      if (answer.inShop) {
        if (!answer.photoBase64) return { saved: false, error: 'No rack photo was taken' };
        const upload = await uploadFile({
          bucket: BUCKET,
          path: `rack-photos/${agencyId}/${input.documentType}`,
          file: base64ToBlob(answer.photoBase64),
        });
        if (!upload.success || !upload.url) {
          return { saved: false, error: upload.error || 'The rack photo could not be uploaded' };
        }
        rackPhoto = upload.url;
      }

      const { error } = await supabase.from('shop_presence_checks').insert({
        agency_id: agencyId,
        user_id: user.id,
        document_type: input.documentType,
        document_id: input.documentId ?? null,
        customer_id: input.customerId ?? null,
        customer_name: input.customerName ?? null,
        in_shop: answer.inShop,
        rack_photo: rackPhoto,
        latitude: input.latitude ?? null,
        longitude: input.longitude ?? null,
      });
      if (error) throw error;

      return { saved: true };
    } catch (error) {
      console.error('[ShopPresence] Could not record the shop check', error);
      return {
        saved: false,
        error: error instanceof Error ? error.message : 'Could not record the shop check',
      };
    }
  }, [user.agencyId, user.id]);

  const dialogProps: ShopPresenceDialogProps = {
    open,
    customerName,
    what,
    onAnswer: answer => settle(answer),
    onCancel: () => settle(null),
  };

  return { ask, save, dialogProps };
};
