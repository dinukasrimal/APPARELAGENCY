import { useState } from 'react';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { AlertTriangle } from 'lucide-react';

interface CancelDocumentDialogProps {
  open: boolean;
  kind: 'invoice' | 'sales order';
  reference: string;
  amount: number;
  onConfirm: (reason: string) => Promise<void> | void;
  onClose: () => void;
}

/**
 * Asks why. A cancellation stays on the record for head office to read, so the
 * reason is required rather than optional.
 */
const CancelDocumentDialog = ({ open, kind, reference, amount, onConfirm, onClose }: CancelDocumentDialogProps) => {
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  const confirm = async () => {
    if (reason.trim().length < 3) return;
    setSaving(true);
    try {
      await onConfirm(reason.trim());
      setReason('');
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) { setReason(''); onClose(); } }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <AlertTriangle className="h-5 w-5 text-amber-600" />
            Cancel this {kind}?
          </DialogTitle>
          <DialogDescription>
            {reference} · LKR {Math.round(amount).toLocaleString()}
            <br />
            It stays on the record marked as cancelled — nothing is deleted — but it stops counting towards sales
            {kind === 'invoice' ? ', the customer stops owing it, and the stock goes back into your inventory.' : '.'}
            <br />
            <span className="mt-2 block font-medium text-amber-700">
              You can only do this today, and only until you clock out.
            </span>
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2">
          <label className="text-sm font-medium">Why is it being cancelled?</label>
          <Textarea
            autoFocus
            placeholder="e.g. raised against the wrong customer"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">Head office sees this on the cancellations report.</p>
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Keep it</Button>
          <Button
            variant="destructive"
            disabled={saving || reason.trim().length < 3}
            onClick={() => void confirm()}
          >
            {saving ? 'Cancelling…' : `Cancel this ${kind}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default CancelDocumentDialog;
