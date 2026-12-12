import { useEffect, useRef, useState } from 'react';
import { User } from '@/types/auth';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Droplet, Receipt, Fuel, Image as ImageIcon, Camera, Check } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { uploadFile, base64ToBlob } from '@/utils/storage';
import ImageModal from '@/components/ui/image-modal';
import { useUserFeatureAccess } from '@/hooks/useUserFeatureAccess';
import InAppCamera from '@/components/camera/InAppCamera';

interface FuelExpensesProps {
  user: User;
}

interface FuelRechargeRow {
  id: string;
  approval_status?: 'pending' | 'approved' | 'rejected' | null;
  decision_note?: string | null;
  agency_id: string;
  user_id: string;
  odometer_km: number;
  litres?: number | null;
  amount?: number | null;
  bill_photo_url: string;
  bill_photo_path: string;
  odometer_photo_url?: string | null;
  odometer_photo_path?: string | null;
  occurred_at: string;
  notes?: string | null;
}

interface AgencyExpenseRow {
  id: string;
  approval_status?: 'pending' | 'approved' | 'rejected' | null;
  decision_note?: string | null;
  agency_id: string;
  user_id: string;
  category: string;
  amount: number;
  bill_photo_url: string;
  bill_photo_path: string;
  occurred_at: string;
  notes?: string | null;
}

/** Where a claim stands: only approved claims are reimbursed. */
const ClaimStatusLine = ({ status, note }: { status?: string | null; note?: string | null }) =>
  status === 'approved' ? (
    <p className="text-xs font-medium text-emerald-700">Approved · will be reimbursed</p>
  ) : status === 'rejected' ? (
    <p className="text-xs font-medium text-red-700">Rejected{note ? ` — ${note}` : ''}</p>
  ) : (
    <p className="text-xs font-medium text-amber-700">Waiting for approval</p>
  );

interface ClaimantOption {
  id: string;
  name: string;
  role: string;
  agencyName: string | null;
}

const STORAGE_BUCKET = 'assets';

const FuelExpenses = ({ user }: FuelExpensesProps) => {
  const { toast } = useToast();
  // Granted to this person, so it no longer depends on which agency is in view.
  const { features } = useUserFeatureAccess(user.id);

  const [fuelOdometer, setFuelOdometer] = useState('');
  const [fuelDate, setFuelDate] = useState('');
  const [fuelNotes, setFuelNotes] = useState('');
  const [fuelBillFile, setFuelBillFile] = useState<File | null>(null);
  const [fuelLitres, setFuelLitres] = useState('');
  const [fuelAmount, setFuelAmount] = useState('');
  // The odometer photograph is the evidence for the reading typed above it, so
  // it is captured in the app rather than chosen from the gallery: a file
  // picker would let an old picture stand in for today's dial.
  const [odometerPhoto, setOdometerPhoto] = useState<string | null>(null);
  const [showOdometerCamera, setShowOdometerCamera] = useState(false);

  const [expenseCategory, setExpenseCategory] = useState('');
  const [expenseAmount, setExpenseAmount] = useState('');
  const [expenseDate, setExpenseDate] = useState('');
  const [expenseNotes, setExpenseNotes] = useState('');
  const [expenseBillFile, setExpenseBillFile] = useState<File | null>(null);

  const [fuelLogs, setFuelLogs] = useState<FuelRechargeRow[]>([]);
  const [expenseLogs, setExpenseLogs] = useState<AgencyExpenseRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitLockRef = useRef(false);
  const [imageModalUrl, setImageModalUrl] = useState<string | null>(null);
  const [imageModalTitle, setImageModalTitle] = useState<string>('');

  const expenseCategories = ['Lodging', 'Food', 'Others'];

  const canAccessModule = user.role === 'superuser' || features.enableFuelExpenses;

  // Head office reviews other people's claims, so they get to choose whose
  // history is on screen. Everyone else only ever sees their own, which is
  // enforced by row-level security rather than by hiding this control.
  const canViewOthers = user.role === 'superuser';
  const [viewUserId, setViewUserId] = useState(user.id);
  const [people, setPeople] = useState<ClaimantOption[]>([]);
  const viewingSelf = viewUserId === user.id;
  const viewedPerson = people.find((p) => p.id === viewUserId);

  // A fuel fill and a meal are claimed by a person, not by an agency, so there
  // is nothing to choose here: the claim is filed against whoever is signed in,
  // and the agency comes from their own profile purely so head office can total
  // it up later. Anyone without an agency on their profile cannot claim.
  const activeAgencyId = user.agencyId || null;
  const disableActions = !activeAgencyId;

  useEffect(() => {
    if (!canViewOthers) return;

    const fetchPeople = async () => {
      const { data, error } = await supabase
        .from('profiles')
        .select('id, name, role, agencies(name)')
        .filter('removed_at', 'is', null)
        .order('name');

      if (error) {
        console.error('Error loading the people list:', error);
        return;
      }

      setPeople(
        (data || []).map((row) => {
          const agency = row.agencies as { name?: string } | null;
          return {
            id: row.id as string,
            name: (row.name as string) || '(unnamed)',
            role: (row.role as string) || '',
            agencyName: agency?.name ?? null,
          };
        }),
      );
    };

    void fetchPeople();
  }, [canViewOthers]);

  useEffect(() => {
    if (!canAccessModule) {
      setFuelLogs([]);
      setExpenseLogs([]);
      setLoading(false);
      return;
    }

    const fetchLogs = async () => {
      try {
        setLoading(true);

        const { data: fuelData, error: fuelError } = await supabase
          .from('fuel_recharges')
          .select('*')
          .eq('user_id', viewUserId)
          .order('occurred_at', { ascending: false });

        if (fuelError) throw fuelError;

        const { data: expenseData, error: expenseError } = await supabase
          .from('agency_expenses')
          .select('*')
          .eq('user_id', viewUserId)
          .order('occurred_at', { ascending: false });

        if (expenseError) throw expenseError;

        setFuelLogs(fuelData || []);
        setExpenseLogs(expenseData || []);
      } catch (error) {
        console.error('Error fetching fuel/expense logs:', error);
        toast({
          title: 'Error',
          description: 'Failed to load fuel and expense logs.',
          variant: 'destructive',
        });
      } finally {
        setLoading(false);
      }
    };

    fetchLogs();
  }, [viewUserId, canAccessModule, toast]);

  const uploadReceipt = async (file: File, path: string) => {
    const extension = file.name.split('.').pop() || 'jpg';
    const fileName = `receipt-${Date.now()}.${extension}`;
    const upload = await uploadFile({
      bucket: STORAGE_BUCKET,
      path,
      file,
      fileName,
    });

    if (!upload.success || !upload.url) {
      throw new Error(upload.error || 'Failed to upload receipt');
    }

    return {
      url: upload.url,
      path: `${path}/${fileName}`,
    };
  };

  const handleFuelSubmit = async () => {
    if (!activeAgencyId) {
      toast({
        title: 'No agency on your profile',
        description: 'An agency has to be set on your profile before you can log fuel.',
        variant: 'destructive',
      });
      return;
    }

    const odometerValue = Number(fuelOdometer);
    if (!odometerValue || odometerValue <= 0) {
      toast({
        title: 'Odometer required',
        description: 'Please enter a valid odometer reading.',
        variant: 'destructive',
      });
      return;
    }

    if (!fuelBillFile) {
      toast({
        title: 'Receipt required',
        description: 'Please upload the fuel bill photo.',
        variant: 'destructive',
      });
      return;
    }

    if (!odometerPhoto) {
      toast({
        title: 'Odometer photo required',
        description: 'Take a photo of the odometer showing the reading you entered.',
        variant: 'destructive',
      });
      return;
    }

    // Litres are what make kilometres per litre possible, so they are asked for
    // rather than optional. A zero or negative figure is rejected by the column
    // constraint anyway; catching it here gives a readable message.
    const litresValue = Number(fuelLitres);
    if (!litresValue || litresValue <= 0) {
      toast({
        title: 'Litres required',
        description: 'Enter how many litres were put in.',
        variant: 'destructive',
      });
      return;
    }

    // The amount is what gets reimbursed, so a fill without one is refused.
    const amountValue = Number(fuelAmount);
    if (fuelAmount.trim() === '' || Number.isNaN(amountValue) || amountValue <= 0) {
      toast({
        title: 'Amount required',
        description: 'Enter the amount paid. It is what will be reimbursed once approved.',
        variant: 'destructive',
      });
      return;
    }

    if (submitLockRef.current) return;
    submitLockRef.current = true;
    setIsSubmitting(true);

    try {
      const path = `agency-${activeAgencyId}/fuel`;
      const receipt = await uploadReceipt(fuelBillFile, path);

      const odometerFileName = `odometer-${Date.now()}.jpg`;
      const odometerUpload = await uploadFile({
        bucket: STORAGE_BUCKET,
        path,
        file: base64ToBlob(odometerPhoto),
        fileName: odometerFileName,
      });
      if (!odometerUpload.success || !odometerUpload.url) {
        throw new Error(odometerUpload.error || 'Failed to upload the odometer photo');
      }

      const { data, error } = await supabase
        .from('fuel_recharges')
        .insert([
          {
            agency_id: activeAgencyId,
            user_id: user.id,
            odometer_km: odometerValue,
            litres: litresValue,
            amount: amountValue,
            bill_photo_url: receipt.url,
            bill_photo_path: receipt.path,
            odometer_photo_url: odometerUpload.url,
            odometer_photo_path: `${path}/${odometerFileName}`,
            occurred_at: fuelDate ? new Date(fuelDate).toISOString() : new Date().toISOString(),
            notes: fuelNotes || null,
          },
        ])
        .select()
        .single();

      if (error) throw error;

      setFuelLogs((prev) => [data, ...prev]);
      setFuelOdometer('');
      setFuelDate('');
      setFuelNotes('');
      setFuelBillFile(null);
      setFuelLitres('');
      setFuelAmount('');
      setOdometerPhoto(null);

      toast({
        title: 'Fuel logged',
        description: 'Fuel recharge saved successfully.',
      });
    } catch (error) {
      console.error('Error logging fuel recharge:', error);
      toast({
        title: 'Error',
        description: error instanceof Error ? error.message : 'Failed to log fuel recharge.',
        variant: 'destructive',
      });
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleExpenseSubmit = async () => {
    if (!activeAgencyId) {
      toast({
        title: 'No agency on your profile',
        description: 'An agency has to be set on your profile before you can log an expense.',
        variant: 'destructive',
      });
      return;
    }

    const amountValue = Number(expenseAmount);
    if (!expenseCategory.trim()) {
      toast({
        title: 'Category required',
        description: 'Please enter an expense category.',
        variant: 'destructive',
      });
      return;
    }

    if (!amountValue || amountValue <= 0) {
      toast({
        title: 'Amount required',
        description: 'Please enter a valid amount.',
        variant: 'destructive',
      });
      return;
    }

    if (!expenseBillFile) {
      toast({
        title: 'Receipt required',
        description: 'Please upload the expense bill photo.',
        variant: 'destructive',
      });
      return;
    }

    if (submitLockRef.current) return;
    submitLockRef.current = true;
    setIsSubmitting(true);

    try {
      const path = `agency-${activeAgencyId}/expenses`;
      const receipt = await uploadReceipt(expenseBillFile, path);

      const { data, error } = await supabase
        .from('agency_expenses')
        .insert([
          {
            agency_id: activeAgencyId,
            user_id: user.id,
            category: expenseCategory.trim(),
            amount: amountValue,
            bill_photo_url: receipt.url,
            bill_photo_path: receipt.path,
            occurred_at: expenseDate ? new Date(expenseDate).toISOString() : new Date().toISOString(),
            notes: expenseNotes || null,
          },
        ])
        .select()
        .single();

      if (error) throw error;

      setExpenseLogs((prev) => [data, ...prev]);
      setExpenseCategory('');
      setExpenseAmount('');
      setExpenseDate('');
      setExpenseNotes('');
      setExpenseBillFile(null);

      toast({
        title: 'Expense logged',
        description: 'Expense saved successfully.',
      });
    } catch (error) {
      console.error('Error logging expense:', error);
      toast({
        title: 'Error',
        description: error instanceof Error ? error.message : 'Failed to log expense.',
        variant: 'destructive',
      });
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  if (!canAccessModule) {
    return (
      <div className="p-6">
        <Card className="bg-white/90 border border-white/20 shadow-lg rounded-2xl">
          <CardContent className="p-8 text-center text-slate-600">
            Fuel and expense logging has not been enabled for you. Head office can turn it on
            under User Features.
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="p-6 space-y-6">
      {canViewOthers && (
        <Card className="bg-white/90 border border-white/20 shadow-lg rounded-2xl">
          <CardHeader>
            <CardTitle className="text-lg font-semibold text-slate-800">Whose claims</CardTitle>
          </CardHeader>
          <CardContent>
            <Select value={viewUserId} onValueChange={setViewUserId}>
              <SelectTrigger className="w-80">
                <SelectValue placeholder="Select a person" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={user.id}>My own claims</SelectItem>
                {people
                  .filter((p) => p.id !== user.id)
                  .map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                      {p.agencyName ? ` · ${p.agencyName}` : ''}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
            {!viewingSelf && (
              <p className="mt-3 text-sm text-slate-600">
                Showing what {viewedPerson?.name ?? 'this person'} claimed. A claim can only ever be
                filed by the person making it, so the forms below stay on your own account.
              </p>
            )}
          </CardContent>
        </Card>
      )}

      {!activeAgencyId && (
        <Card className="border-amber-300 bg-amber-50/70 shadow-lg rounded-2xl">
          <CardHeader>
            <CardTitle className="text-lg font-semibold text-amber-900">
              No agency on your profile
            </CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-amber-900">
            <p>
              Fuel and expenses are claimed by a person and totalled up under their agency, so an
              agency has to be set on your profile before you can log anything. Head office can set
              it under User Management.
            </p>
            <p className="mt-2">Your own past claims, if any, are still listed below.</p>
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card className="bg-white/90 border border-white/20 shadow-lg rounded-2xl">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-slate-800">
              <Fuel className="h-5 w-5 text-emerald-600" />
              Fuel Recharge
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <Label>Odometer (km)</Label>
              <Input
                type="number"
                min="0"
                value={fuelOdometer}
                onChange={(e) => setFuelOdometer(e.target.value)}
              />
            </div>

            {/* Appears only once a reading has been typed, so the photo is
                taken to back up a specific number rather than in the
                abstract. */}
            {Number(fuelOdometer) > 0 && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3">
                <Label className="text-emerald-900">
                  Odometer photo for {Number(fuelOdometer).toLocaleString()} km
                </Label>
                {odometerPhoto ? (
                  <div className="mt-2 space-y-2">
                    <img
                      src={odometerPhoto}
                      alt="Odometer reading"
                      className="h-32 w-full rounded-lg border border-emerald-300 object-cover"
                    />
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1 text-sm text-emerald-700">
                        <Check className="h-4 w-4" /> Photo taken
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setShowOdometerCamera(true)}
                      >
                        Retake
                      </Button>
                    </div>
                  </div>
                ) : (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      className="mt-2 w-full border-emerald-300"
                      onClick={() => setShowOdometerCamera(true)}
                    >
                      <Camera className="mr-2 h-4 w-4" />
                      Take odometer photo
                    </Button>
                    <p className="mt-2 text-xs text-emerald-800">
                      Required. Photograph the dial so the reading above can be checked.
                    </p>
                  </>
                )}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Litres</Label>
                <Input
                  type="number"
                  min="0"
                  step="0.01"
                  value={fuelLitres}
                  onChange={(e) => setFuelLitres(e.target.value)}
                />
              </div>
              <div>
                <Label>Amount paid (LKR) *</Label>
                <Input
                  type="number"
                  min="0"
                  step="0.01"
                  value={fuelAmount}
                  onChange={(e) => setFuelAmount(e.target.value)}
                />
              </div>
            </div>
            <div>
              <Label>Date & Time</Label>
              <Input
                type="datetime-local"
                value={fuelDate}
                onChange={(e) => setFuelDate(e.target.value)}
              />
            </div>
            <div>
              <Label>Fuel Bill Photo</Label>
              <Input
                type="file"
                accept="image/*"
                onChange={(e) => setFuelBillFile(e.target.files?.[0] || null)}
              />
            </div>
            <div>
              <Label>Notes</Label>
              <Textarea value={fuelNotes} onChange={(e) => setFuelNotes(e.target.value)} />
            </div>
            <Button onClick={handleFuelSubmit} className="w-full" disabled={disableActions || isSubmitting}>
              {isSubmitting ? 'Saving...' : 'Log Fuel'}
            </Button>
          </CardContent>
        </Card>

        <Card className="bg-white/90 border border-white/20 shadow-lg rounded-2xl">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-slate-800">
              <Receipt className="h-5 w-5 text-blue-600" />
              Other Expenses
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <Label>Category</Label>
              <Select value={expenseCategory} onValueChange={setExpenseCategory}>
                <SelectTrigger>
                  <SelectValue placeholder="Select a category" />
                </SelectTrigger>
                <SelectContent>
                  {expenseCategories.map((category) => (
                    <SelectItem key={category} value={category}>
                      {category}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Amount</Label>
              <Input
                type="number"
                min="0"
                value={expenseAmount}
                onChange={(e) => setExpenseAmount(e.target.value)}
              />
            </div>
            <div>
              <Label>Date & Time</Label>
              <Input
                type="datetime-local"
                value={expenseDate}
                onChange={(e) => setExpenseDate(e.target.value)}
              />
            </div>
            <div>
              <Label>Expense Bill Photo</Label>
              <Input
                type="file"
                accept="image/*"
                onChange={(e) => setExpenseBillFile(e.target.files?.[0] || null)}
              />
            </div>
            <div>
              <Label>Notes</Label>
              <Textarea value={expenseNotes} onChange={(e) => setExpenseNotes(e.target.value)} />
            </div>
            <Button onClick={handleExpenseSubmit} className="w-full" disabled={disableActions || isSubmitting}>
              {isSubmitting ? 'Saving...' : 'Log Expense'}
            </Button>
          </CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card className="bg-white/90 border border-white/20 shadow-lg rounded-2xl">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-slate-800">
              <Droplet className="h-5 w-5 text-emerald-600" />
              {viewingSelf ? 'My Fuel Logs' : `${viewedPerson?.name ?? 'Their'} — Fuel Logs`}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {loading ? (
              <p className="text-slate-500">Loading...</p>
            ) : fuelLogs.length === 0 ? (
              <p className="text-slate-500">
                {viewingSelf
                  ? 'You have not logged any fuel yet.'
                  : `${viewedPerson?.name ?? 'This person'} has not logged any fuel.`}
              </p>
            ) : (
              <div className="space-y-3">
                {fuelLogs.map((log) => (
                  <div key={log.id} className="flex items-center justify-between p-3 border rounded-xl">
                    <div>
                      <p className="font-medium text-slate-800">
                        {log.odometer_km.toLocaleString()} km
                        {log.litres ? <span className="text-slate-600"> · {log.litres} L</span> : null}
                        {log.amount ? (
                          <span className="text-slate-600">
                            {' '}
                            · LKR {Number(log.amount).toLocaleString()}
                          </span>
                        ) : null}
                      </p>
                      <p className="text-xs text-slate-500">
                        {new Date(log.occurred_at).toLocaleString()}
                      </p>
                      <ClaimStatusLine status={log.approval_status} note={log.decision_note} />
                    </div>
                    <div className="flex gap-2">
                      {log.odometer_photo_url && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setImageModalUrl(log.odometer_photo_url as string);
                            setImageModalTitle(`Odometer · ${log.odometer_km.toLocaleString()} km`);
                          }}
                        >
                          <Camera className="h-4 w-4 mr-1" />
                          Odometer
                        </Button>
                      )}
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setImageModalUrl(log.bill_photo_url);
                          setImageModalTitle('Fuel Bill');
                        }}
                      >
                        <ImageIcon className="h-4 w-4 mr-1" />
                        Bill
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="bg-white/90 border border-white/20 shadow-lg rounded-2xl">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-slate-800">
              <Receipt className="h-5 w-5 text-blue-600" />
              {viewingSelf ? 'My Expense Logs' : `${viewedPerson?.name ?? 'Their'} — Expense Logs`}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {loading ? (
              <p className="text-slate-500">Loading...</p>
            ) : expenseLogs.length === 0 ? (
              <p className="text-slate-500">
                {viewingSelf
                  ? 'You have not logged any expenses yet.'
                  : `${viewedPerson?.name ?? 'This person'} has not logged any expenses.`}
              </p>
            ) : (
              <div className="space-y-3">
                {expenseLogs.map((log) => (
                  <div key={log.id} className="flex items-center justify-between p-3 border rounded-xl">
                    <div>
                      <p className="font-medium text-slate-800">{log.category}</p>
                      <p className="text-xs text-slate-500">
                        LKR {Number(log.amount).toLocaleString()} · {new Date(log.occurred_at).toLocaleString()}
                      </p>
                      <ClaimStatusLine status={log.approval_status} note={log.decision_note} />
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setImageModalUrl(log.bill_photo_url);
                        setImageModalTitle('Expense Bill');
                      }}
                    >
                      <ImageIcon className="h-4 w-4 mr-1" />
                      View
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {showOdometerCamera && (
        <InAppCamera
          onPhotoTaken={(photo) => {
            setOdometerPhoto(photo);
            setShowOdometerCamera(false);
          }}
          onCancel={() => setShowOdometerCamera(false)}
        />
      )}

      <ImageModal
        isOpen={Boolean(imageModalUrl)}
        onClose={() => setImageModalUrl(null)}
        imageUrl={imageModalUrl || ''}
        title={imageModalTitle}
      />
    </div>
  );
};

export default FuelExpenses;
