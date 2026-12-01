import { useCallback, useEffect, useState } from 'react';
import { User } from '@/types/auth';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { ArrowLeft, Bell, MessageSquare, Plus, RefreshCw, Save, Trash2 } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';

interface Props {
  user: User;
  onBack: () => void;
}

interface WhatsAppGroup {
  id: string;
  name: string;
}

/**
 * Where a purchase order goes when an agency raises one.
 *
 * The spreadsheet goes to one WhatsApp group, picked from the groups the
 * connected WhatsApp number is actually in — typing a chat id by hand is how
 * orders end up in nobody's chat.
 *
 * The old SMS route is kept below it, switched off, so it can be turned back on
 * in one click if WhatsApp ever stops working.
 */
const PONotificationSettings = ({ onBack }: Props) => {
  const [phones, setPhones] = useState<string[]>(['']);
  const [groupId, setGroupId] = useState('');
  const [groups, setGroups] = useState<WhatsAppGroup[]>([]);
  const [groupsError, setGroupsError] = useState<string | null>(null);
  const [loadingGroups, setLoadingGroups] = useState(false);
  const [smsEnabled, setSmsEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const { toast } = useToast();

  useEffect(() => {
    (async () => {
      const { data } = await supabase
        .from('app_settings')
        .select('key, value')
        .in('key', ['po_notification_phones', 'po_whatsapp_group_id', 'po_sms_enabled']);

      const settings = new Map((data || []).map(row => [row.key, row.value ?? '']));
      const saved = (settings.get('po_notification_phones') || '')
        .split(',').map(phone => phone.trim()).filter(Boolean);
      setPhones(saved.length > 0 ? saved : ['']);
      setGroupId((settings.get('po_whatsapp_group_id') || '').trim());
      setSmsEnabled((settings.get('po_sms_enabled') || '').trim() === 'true');
      setLoading(false);
    })();
  }, []);

  const loadGroups = useCallback(async () => {
    setLoadingGroups(true);
    setGroupsError(null);
    try {
      const { data, error } = await supabase.functions.invoke('send-purchase-order-whatsapp', {
        body: { list_groups: true },
      });
      if (error) throw error;
      const result = data as { ok?: boolean; groups?: WhatsAppGroup[]; error?: string; response?: string };
      if (!result?.ok) throw new Error(result?.error || result?.response || 'WhatsApp did not answer');
      setGroups(result.groups ?? []);
    } catch (error) {
      setGroupsError(error instanceof Error ? error.message : 'Could not reach WhatsApp');
    } finally {
      setLoadingGroups(false);
    }
  }, []);

  useEffect(() => { void loadGroups(); }, [loadGroups]);

  const handleSave = async () => {
    setSaving(true);
    const cleaned = phones.map(phone => phone.trim()).filter(Boolean);
    const now = new Date().toISOString();

    const { error } = await supabase.from('app_settings').upsert([
      { key: 'po_whatsapp_group_id', value: groupId.trim(), updated_at: now },
      { key: 'po_sms_enabled', value: smsEnabled ? 'true' : 'false', updated_at: now },
      { key: 'po_notification_phones', value: cleaned.join(','), updated_at: now },
    ]);

    if (error) {
      toast({ title: 'Error', description: 'Failed to save settings', variant: 'destructive' });
    } else {
      toast({ title: 'Saved', description: 'Purchase order notifications updated' });
    }
    setSaving(false);
  };

  const updatePhone = (index: number, value: string) => {
    setPhones(previous => previous.map((phone, i) => (i === index ? value : phone)));
  };

  const addPhone = () => setPhones(previous => [...previous, '']);
  const removePhone = (index: number) => setPhones(previous => previous.filter((_, i) => i !== index));

  // A group saved earlier but missing from the list — the number may have left
  // it. Shown as an option anyway, so saving does not silently drop it.
  const selectable = groupId && !groups.some(group => group.id === groupId)
    ? [...groups, { id: groupId, name: `${groupId} (not in the current group list)` }]
    : groups;

  return (
    <div className="p-4 max-w-xl mx-auto space-y-4">
      <Button variant="ghost" onClick={onBack} className="mb-2 flex items-center gap-2">
        <ArrowLeft className="h-4 w-4" /> Back
      </Button>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <MessageSquare className="h-5 w-5" />
            Purchase Order WhatsApp Group
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            When an agency submits a purchase order, the order is sent to this group as an Excel file,
            ready to work from.
          </p>
        </CardHeader>
        <CardContent className="space-y-4">
          {loading ? (
            <p className="text-sm text-muted-foreground">Loading...</p>
          ) : (
            <>
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label>Group to send to</Label>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void loadGroups()}
                    disabled={loadingGroups}
                    className="h-7 gap-1 text-xs"
                  >
                    <RefreshCw className={`h-3 w-3 ${loadingGroups ? 'animate-spin' : ''}`} />
                    Refresh list
                  </Button>
                </div>

                <Select value={groupId} onValueChange={setGroupId}>
                  <SelectTrigger>
                    <SelectValue placeholder={loadingGroups ? 'Loading groups…' : 'Choose a group'} />
                  </SelectTrigger>
                  <SelectContent>
                    {selectable.map(group => (
                      <SelectItem key={group.id} value={group.id}>{group.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                {groupsError && (
                  <p className="text-xs text-destructive">
                    Could not load the group list: {groupsError}
                  </p>
                )}
                {!groupsError && !loadingGroups && groups.length === 0 && (
                  <p className="text-xs text-muted-foreground">
                    No groups found. Add the WhatsApp number used by this system to the group first,
                    then refresh.
                  </p>
                )}
                {!groupId && (
                  <p className="text-xs text-destructive">
                    No group chosen — purchase orders are being saved but nobody is being notified.
                  </p>
                )}
              </div>

              <Button onClick={handleSave} disabled={saving} className="w-full flex items-center gap-2">
                <Save className="h-4 w-4" />
                {saving ? 'Saving...' : 'Save'}
              </Button>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Bell className="h-5 w-5" />
            SMS notifications (old route)
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            Before WhatsApp, a text message with a link to a PDF was sent to these numbers. It is off
            unless you switch it on, and it is kept only as a fallback.
          </p>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between rounded-md border p-3">
            <div>
              <p className="text-sm font-medium">Also send the SMS</p>
              <p className="text-xs text-muted-foreground">In addition to the WhatsApp spreadsheet.</p>
            </div>
            <Switch checked={smsEnabled} onCheckedChange={setSmsEnabled} />
          </div>

          {smsEnabled && (
            <>
              {phones.map((phone, index) => (
                <div key={index} className="flex gap-2 items-center">
                  <div className="flex-1">
                    <Label className="text-xs text-muted-foreground mb-1 block">
                      Phone number {index + 1}
                    </Label>
                    <Input
                      placeholder="e.g. 0771234567"
                      value={phone}
                      onChange={event => updatePhone(index, event.target.value)}
                    />
                  </div>
                  {phones.length > 1 && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="mt-5 text-destructive hover:text-destructive"
                      onClick={() => removePhone(index)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  )}
                </div>
              ))}

              <Button variant="outline" size="sm" onClick={addPhone} className="flex items-center gap-2">
                <Plus className="h-4 w-4" /> Add another number
              </Button>
            </>
          )}

          <Button onClick={handleSave} disabled={saving} variant="outline" className="w-full flex items-center gap-2">
            <Save className="h-4 w-4" />
            {saving ? 'Saving...' : 'Save'}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
};

export default PONotificationSettings;
