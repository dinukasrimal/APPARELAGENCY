import { useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Camera, Check, MapPin, RotateCcw, Store, X } from 'lucide-react';
import InAppCamera from '@/components/camera/InAppCamera';

export interface ShopPresenceAnswer {
  inShop: boolean;
  /** Base64 JPEG of our product rack. Always present when inShop is true. */
  photoBase64?: string;
}

export interface ShopPresenceDialogProps {
  open: boolean;
  /** Shown in the question, so the person knows which shop is meant. */
  customerName?: string | null;
  /** What is being recorded, for the wording. */
  what: string;
  onAnswer: (answer: ShopPresenceAnswer) => void;
  onCancel: () => void;
}

/**
 * Asks whether the person is standing in the shop, and if they are, makes them
 * photograph our product rack before the work can be recorded.
 *
 * There is no way past the photo: answering yes shows the camera and the
 * confirm button stays disabled until a picture exists. Answering no is a
 * single tap and is recorded as such — the point is an honest answer, not a
 * forced yes.
 */
const ShopPresenceDialog = ({
  open, customerName, what, onAnswer, onCancel,
}: ShopPresenceDialogProps) => {
  const [stage, setStage] = useState<'ask' | 'camera' | 'review'>('ask');
  const [photo, setPhoto] = useState<string>('');

  const reset = () => {
    setStage('ask');
    setPhoto('');
  };

  const answerNo = () => {
    reset();
    onAnswer({ inShop: false });
  };

  const confirmYes = () => {
    if (!photo) return;
    const captured = photo;
    reset();
    onAnswer({ inShop: true, photoBase64: captured });
  };

  const cancel = () => {
    reset();
    onCancel();
  };

  if (open && stage === 'camera') {
    return (
      <InAppCamera
        onPhotoTaken={photoData => { setPhoto(photoData); setStage('review'); }}
        onCancel={() => setStage('ask')}
      />
    );
  }

  return (
    <Dialog open={open} onOpenChange={next => { if (!next) cancel(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Store className="h-5 w-5" />
            Are you at the shop?
          </DialogTitle>
          <DialogDescription>
            {customerName
              ? <>You are recording {what} for <strong>{customerName}</strong>.</>
              : <>You are recording {what}.</>}
            {' '}If you are standing in the shop, take a photo of our product rack.
          </DialogDescription>
        </DialogHeader>

        {stage === 'review' && photo && (
          <div className="space-y-2">
            <img
              src={photo}
              alt="Our product rack"
              className="w-full rounded-lg border object-cover"
            />
            <Button
              variant="outline"
              size="sm"
              className="w-full"
              onClick={() => setStage('camera')}
            >
              <RotateCcw className="mr-2 h-4 w-4" />
              Retake the photo
            </Button>
          </div>
        )}

        {stage === 'ask' && (
          <div className="flex items-start gap-2 rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground">
            <MapPin className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              The answer and the photo are saved against this record and appear in the
              daily activity log.
            </span>
          </div>
        )}

        <DialogFooter className="flex-col gap-2 sm:flex-col">
          {stage === 'ask' ? (
            <>
              <Button className="w-full" onClick={() => setStage('camera')}>
                <Camera className="mr-2 h-4 w-4" />
                Yes — take the rack photo
              </Button>
              <Button variant="outline" className="w-full" onClick={answerNo}>
                <X className="mr-2 h-4 w-4" />
                No, I am not at the shop
              </Button>
            </>
          ) : (
            <Button className="w-full" disabled={!photo} onClick={confirmYes}>
              <Check className="mr-2 h-4 w-4" />
              Use this photo and continue
            </Button>
          )}
          <Button variant="ghost" size="sm" className="w-full" onClick={cancel}>
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default ShopPresenceDialog;
