import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';

export interface UserFeatureAccess {
  enableTimeTrackingOdometer: boolean;
  enableFuelExpenses: boolean;
}

const DEFAULT_FEATURES: UserFeatureAccess = {
  enableTimeTrackingOdometer: false,
  enableFuelExpenses: false,
};

/**
 * Whether this person gets odometer capture and the fuel/expenses module.
 *
 * Granted per person, not per agency: several people share one agency's
 * inventory but only some of them run a vehicle, so an agency-wide switch gave
 * the features to clerks who had no use for them.
 *
 * Nothing is granted by default. A missing row means off, which is also what a
 * failed read gives, so a lost connection can never open a feature up.
 */
export const useUserFeatureAccess = (userId?: string | null) => {
  const [features, setFeatures] = useState<UserFeatureAccess>(DEFAULT_FEATURES);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!userId) {
      setFeatures(DEFAULT_FEATURES);
      setError(null);
      return;
    }

    try {
      setLoading(true);
      setError(null);

      const { data, error: queryError } = await supabase
        .from('user_feature_access')
        .select('enable_time_tracking_odometer, enable_fuel_expenses')
        .eq('user_id', userId)
        .maybeSingle();

      if (queryError) throw queryError;

      setFeatures({
        enableTimeTrackingOdometer: data?.enable_time_tracking_odometer ?? false,
        enableFuelExpenses: data?.enable_fuel_expenses ?? false,
      });
    } catch (err) {
      console.error('Could not read this user\'s feature access:', err);
      setError('Failed to fetch feature access');
      setFeatures(DEFAULT_FEATURES);
    } finally {
      setLoading(false);
    }
  }, [userId]);

  useEffect(() => { void load(); }, [load]);

  return { features, loading, error, refresh: load };
};
