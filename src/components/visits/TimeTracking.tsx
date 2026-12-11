import DayEndSummaryDialog, { DaySummary } from './DayEndSummaryDialog';
import { useState, useEffect, useRef } from 'react';
import { Capacitor } from '@capacitor/core';
import { Geolocation } from '@capacitor/geolocation';
import { User } from '@/types/auth';
import { TimeTracking as TimeTrackingType, TimeTrackingRoutePoint, TimeTrackingOdometerEntry } from '@/types/visits';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Clock, MapPin, Calendar, Play, Square, Camera } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { Database } from '@/integrations/supabase/types';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useAgencies } from '@/hooks/useAgency';
import { useUserFeatureAccess } from '@/hooks/useUserFeatureAccess';
import { uploadFile } from '@/utils/storage';
import ImageModal from '@/components/ui/image-modal';

const ROUTE_RECORD_INTERVAL_MS = 60_000; // capture roughly every minute
const ROUTE_DISTANCE_THRESHOLD_METERS = 30; // record if moved ~30 meters

type TimeTrackingRow = Database['public']['Tables']['time_tracking']['Row'];
type RoutePointRow = Database['public']['Tables']['time_tracking_route_points']['Row'];
type OdometerRow = Database['public']['Tables']['time_tracking_odometer_entries']['Row'];

type LocationSample = {
  latitude: number;
  longitude: number;
  accuracy?: number | null;
  speed?: number | null;
  timestamp: number;
};

const toRadians = (value: number) => (value * Math.PI) / 180;

const calculateDistanceMeters = (
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
) => {
  const earthRadiusMeters = 6371000; // average earth radius in meters
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return earthRadiusMeters * c;
};

interface TimeTrackingProps {
  user: User;
}

const TimeTracking = ({ user }: TimeTrackingProps) => {
  const [timeRecords, setTimeRecords] = useState<TimeTrackingType[]>([]);
  const [todayRecord, setTodayRecord] = useState<TimeTrackingType | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedDate, setSelectedDate] = useState(new Date().toISOString().split('T')[0]);
  const [isClockedIn, setIsClockedIn] = useState(false);
  const [currentDuration, setCurrentDuration] = useState<string>('');
  const { toast } = useToast();
  const { agencies } = useAgencies();
  const [selectedAgencyId, setSelectedAgencyId] = useState<string | null>(
    user.role === 'superuser' ? null : user.agencyId || null
  );
  // Granted to this person, so it no longer depends on which agency is in view.
  const { features } = useUserFeatureAccess(user.id);
  const [odometerKm, setOdometerKm] = useState('');
  const [odometerPhoto, setOdometerPhoto] = useState<File | null>(null);
  const [odometerUploading, setOdometerUploading] = useState(false);
  const [imageModalUrl, setImageModalUrl] = useState<string | null>(null);
  const [imageModalTitle, setImageModalTitle] = useState('');
  const locationWatchIdRef = useRef<string | number | null>(null);
  const locationWatchSourceRef = useRef<'native' | 'web' | null>(null);
  const lastRoutePersistRef = useRef<number>(0);
  const lastRecordedPointRef = useRef<{ latitude: number; longitude: number } | null>(null);

  const requiresOdometer = user.role !== 'superuser' && features.enableTimeTrackingOdometer;
  const clockInDisabled = requiresOdometer && (!odometerKm || !odometerPhoto);
  const clockOutDisabled = requiresOdometer && (!odometerKm || !odometerPhoto);

  const stopLocationWatch = () => {
    const watchId = locationWatchIdRef.current;
    if (!watchId) {
      locationWatchSourceRef.current = null;
      return;
    }

    if (locationWatchSourceRef.current === 'web' && typeof navigator !== 'undefined' && navigator.geolocation && typeof navigator.geolocation.clearWatch === 'function') {
      navigator.geolocation.clearWatch(watchId as number);
    }

    if (locationWatchSourceRef.current === 'native') {
      Geolocation.clearWatch({ id: String(watchId) }).catch((error) => {
        console.error('Error clearing native geolocation watch:', error);
      });
    }

    locationWatchIdRef.current = null;
    locationWatchSourceRef.current = null;
  };

  useEffect(() => {
    fetchTimeRecords();
    checkTodayClockIn();
  }, [selectedDate, selectedAgencyId]);

  useEffect(() => {
    return () => {
      stopLocationWatch();
    };
  }, []);

  // Update current duration every minute when clocked in
  useEffect(() => {
    let interval: NodeJS.Timeout;
    
    if (isClockedIn && todayRecord) {
      const updateDuration = () => {
        const now = new Date();
        const clockInTime = new Date(todayRecord.clockInTime);
        const diffMs = now.getTime() - clockInTime.getTime();
        const hours = Math.floor(diffMs / (1000 * 60 * 60));
        const minutes = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));
        setCurrentDuration(`${hours}h ${minutes}m`);
      };

      updateDuration();
      interval = setInterval(updateDuration, 60000); // Update every minute
    }

    return () => {
      if (interval) clearInterval(interval);
    };
  }, [isClockedIn, todayRecord]);

  useEffect(() => {
    stopLocationWatch();

    if (!isClockedIn || !todayRecord) {
      lastRecordedPointRef.current = null;
      lastRoutePersistRef.current = 0;
      return;
    }

    if (todayRecord.routePoints && todayRecord.routePoints.length > 0) {
      const lastPoint = todayRecord.routePoints[todayRecord.routePoints.length - 1];
      lastRecordedPointRef.current = {
        latitude: lastPoint.latitude,
        longitude: lastPoint.longitude,
      };
      lastRoutePersistRef.current = lastPoint.recordedAt.getTime();
    } else if (todayRecord.clockInLatitude && todayRecord.clockInLongitude) {
      lastRecordedPointRef.current = {
        latitude: todayRecord.clockInLatitude,
        longitude: todayRecord.clockInLongitude,
      };
      lastRoutePersistRef.current = todayRecord.clockInTime.getTime();
    } else {
      lastRecordedPointRef.current = null;
      lastRoutePersistRef.current = 0;
    }

    const activeRecordId = todayRecord.id;

    const handlePositionUpdate = async (sample: LocationSample) => {
      const { latitude, longitude, accuracy, speed, timestamp } = sample;

      const lastPoint = lastRecordedPointRef.current;
      const now = Date.now();

      const distanceMoved = lastPoint
        ? calculateDistanceMeters(lastPoint.latitude, lastPoint.longitude, latitude, longitude)
        : Number.POSITIVE_INFINITY;
      const intervalElapsed = now - lastRoutePersistRef.current >= ROUTE_RECORD_INTERVAL_MS;

      if (distanceMoved < ROUTE_DISTANCE_THRESHOLD_METERS && !intervalElapsed) {
        return;
      }

      lastRecordedPointRef.current = { latitude, longitude };
      lastRoutePersistRef.current = now;

      const { data, error } = await supabase
        .from('time_tracking_route_points')
        .insert([
          {
            time_tracking_id: activeRecordId,
            latitude,
            longitude,
            accuracy,
            speed,
            recorded_at: new Date(timestamp).toISOString(),
          },
        ])
        .select()
        .single();

      if (error) {
        console.error('Error saving route point:', error);
        return;
      }

      const point: TimeTrackingRoutePoint = {
        id: data.id,
        timeTrackingId: data.time_tracking_id,
        latitude: data.latitude,
        longitude: data.longitude,
        accuracy: data.accuracy,
        speed: data.speed,
        recordedAt: new Date(data.recorded_at),
      };

      setTodayRecord((prev) => {
        if (!prev || prev.id !== activeRecordId) return prev;
        return {
          ...prev,
          routePoints: [...(prev.routePoints ?? []), point],
        };
      });

      setTimeRecords((prev) =>
        prev.map((record) =>
          record.id === activeRecordId
            ? {
                ...record,
                routePoints: [...(record.routePoints ?? []), point],
              }
            : record
        )
      );
    };

    const startWebWatch = () => {
      if (typeof navigator === 'undefined' || !navigator.geolocation || typeof navigator.geolocation.watchPosition !== 'function') {
        console.warn('Web geolocation watch is not available in this environment.');
        return;
      }

      try {
        const id = navigator.geolocation.watchPosition(
          (position) => {
            handlePositionUpdate({
              latitude: position.coords.latitude,
              longitude: position.coords.longitude,
              accuracy: position.coords.accuracy ?? null,
              speed: position.coords.speed ?? null,
              timestamp: position.timestamp || Date.now(),
            });
          },
          (error) => {
            console.error('Web geolocation watch error:', error);
          },
          {
            enableHighAccuracy: true,
            maximumAge: 15000,
            timeout: 20000,
          }
        );

        locationWatchIdRef.current = id;
        locationWatchSourceRef.current = 'web';
      } catch (error) {
        console.error('Unable to start web geolocation watch:', error);
      }
    };

    const startNativeWatch = async () => {
      try {
        if (!Capacitor.isPluginAvailable('Geolocation')) {
          console.warn('Capacitor Geolocation plugin not available on this platform.');
          startWebWatch();
          return;
        }

        let permissions;
        try {
          permissions = await Geolocation.checkPermissions();
        } catch (permissionError) {
          console.error('Unable to check geolocation permissions:', permissionError);
          permissions = undefined;
        }

        if (!permissions || permissions.location === 'denied' || permissions.location === 'prompt') {
          try {
            const request = await Geolocation.requestPermissions();
            if (request.location === 'denied') {
              console.warn('Location permission denied on native platform. Route tracking disabled.');
              return;
            }
          } catch (requestError) {
            console.error('Unable to request geolocation permissions:', requestError);
            return;
          }
        }

        const id = await Geolocation.watchPosition(
          {
            enableHighAccuracy: true,
            timeout: 20000,
          },
          (position, error) => {
            if (error) {
              console.error('Native geolocation watch error:', error);
              return;
            }
            if (!position) return;

            handlePositionUpdate({
              latitude: position.coords.latitude,
              longitude: position.coords.longitude,
              accuracy: position.coords.accuracy ?? null,
              speed: position.coords.speed ?? null,
              timestamp: position.timestamp ?? Date.now(),
            });
          }
        );

        if (id) {
          locationWatchIdRef.current = id;
          locationWatchSourceRef.current = 'native';
        }
      } catch (error) {
        console.error('Unable to start native geolocation watch:', error);
      }
    };

    if (Capacitor.getPlatform() !== 'web') {
      startNativeWatch();
    } else {
      startWebWatch();
    }

    return () => {
      stopLocationWatch();
    };
  }, [isClockedIn, todayRecord?.id]);

  const transformTimeRecord = (record: TimeTrackingRow): TimeTrackingType => ({
    id: record.id,
    agencyId: record.agency_id,
    userId: record.user_id,
    clockInTime: new Date(record.clock_in_time),
    clockOutTime: record.clock_out_time ? new Date(record.clock_out_time) : undefined,
    clockInLatitude: record.clock_in_latitude,
    clockInLongitude: record.clock_in_longitude,
    clockOutLatitude: record.clock_out_latitude,
    clockOutLongitude: record.clock_out_longitude,
    totalHours: record.total_hours,
    date: record.date,
    createdAt: new Date(record.created_at),
    routePoints: [],
    odometerEntry: null,
  });

  const attachRoutesToRecords = async (
    records: TimeTrackingType[]
  ): Promise<TimeTrackingType[]> => {
    if (records.length === 0) return records;

    const recordIds = records.map((record) => record.id);

    const { data, error } = await supabase
      .from('time_tracking_route_points')
      .select<RoutePointRow>('id, time_tracking_id, latitude, longitude, recorded_at, accuracy, speed')
      .in('time_tracking_id', recordIds)
      .order('recorded_at', { ascending: true });

    if (error) {
      console.error('Error fetching time tracking route points:', error);
      return records;
    }

    const grouped = new Map<string, TimeTrackingRoutePoint[]>();

    (data || []).forEach((point: RoutePointRow) => {
      const routePoint: TimeTrackingRoutePoint = {
        id: point.id,
        timeTrackingId: point.time_tracking_id,
        latitude: point.latitude,
        longitude: point.longitude,
        recordedAt: new Date(point.recorded_at),
        accuracy: point.accuracy,
        speed: point.speed,
      };

      const list = grouped.get(point.time_tracking_id) ?? [];
      list.push(routePoint);
      grouped.set(point.time_tracking_id, list);
    });

    return records.map((record) => ({
      ...record,
      routePoints: grouped.get(record.id) ?? [],
    }));
  };

  const attachOdometerEntries = async (
    records: TimeTrackingType[]
  ): Promise<TimeTrackingType[]> => {
    if (records.length === 0) return records;

    const recordIds = records.map((record) => record.id);
    const { data, error } = await supabase
      .from('time_tracking_odometer_entries')
      .select<OdometerRow>('id, time_tracking_id, agency_id, user_id, odometer_km, photo_url, photo_path, created_at')
      .in('time_tracking_id', recordIds)
      .order('created_at', { ascending: false });

    if (error) {
      console.error('Error fetching odometer entries:', error);
      return records;
    }

    const grouped = new Map<string, TimeTrackingOdometerEntry>();

    (data || []).forEach((entry: OdometerRow) => {
      if (grouped.has(entry.time_tracking_id)) return;
      grouped.set(entry.time_tracking_id, {
        id: entry.id,
        timeTrackingId: entry.time_tracking_id,
        agencyId: entry.agency_id,
        userId: entry.user_id,
        odometerKm: Number(entry.odometer_km),
        photoUrl: entry.photo_url,
        photoPath: entry.photo_path,
        createdAt: new Date(entry.created_at),
      });
    });

    return records.map((record) => ({
      ...record,
      odometerEntry: grouped.get(record.id) ?? null,
    }));
  };

  const fetchTimeRecords = async () => {
    try {
      const agencyId = user.role === 'superuser' ? selectedAgencyId : user.agencyId;

      if (user.role === 'superuser' && !agencyId) {
        setTimeRecords([]);
        setLoading(false);
        return;
      }

      let query = supabase
        .from('time_tracking')
        .select<TimeTrackingRow>('*')
        .eq('date', selectedDate)
        .order('clock_in_time', { ascending: false });

      if (user.role === 'superuser') {
        query = query.eq('agency_id', agencyId as string);
      } else {
        query = query.eq('user_id', user.id);
      }

      const { data, error } = await query;

      if (error) throw error;
      
      // Transform database data to match our TypeScript interface
      const transformedRecords = (data || []).map(transformTimeRecord);
      const enrichedRecords = await attachRoutesToRecords(transformedRecords);
      const enrichedWithOdometer = await attachOdometerEntries(enrichedRecords);
      setTimeRecords(enrichedWithOdometer);
    } catch (error) {
      console.error('Error fetching time records:', error);
      toast({
        title: "Error",
        description: "Failed to fetch time records",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  const checkTodayClockIn = async () => {
    const today = new Date().toISOString().split('T')[0];
    try {
      if (user.role === 'superuser') {
        setIsClockedIn(false);
        setTodayRecord(null);
        return;
      }

      const { data, error } = await supabase
        .from('time_tracking')
        .select<TimeTrackingRow>('*')
        .eq('user_id', user.id)
        .eq('date', today)
        .is('clock_out_time', null)
        .limit(1);

      if (error) {
        console.error('Error checking today clock in:', error);
        setIsClockedIn(false);
        setTodayRecord(null);
        return;
      }

      if (data && data.length > 0) {
        const transformedRecord = transformTimeRecord(data[0]);
        const [enrichedRecord] = await attachRoutesToRecords([transformedRecord]);
        const [withOdometer] = await attachOdometerEntries([enrichedRecord || transformedRecord]);
        setTodayRecord(withOdometer || enrichedRecord || transformedRecord);
        setIsClockedIn(true);
      } else {
        setIsClockedIn(false);
        setTodayRecord(null);
      }
    } catch (error) {
      console.error('Error in checkTodayClockIn:', error);
      setIsClockedIn(false);
      setTodayRecord(null);
    }
  };

  const getCurrentLocation = async (): Promise<LocationSample> => {
    const fallback = (): LocationSample => ({
      latitude: 28.6139 + Math.random() * 0.01,
      longitude: 77.2090 + Math.random() * 0.01,
      accuracy: null,
      speed: null,
      timestamp: Date.now(),
    });

    try {
      if (Capacitor.getPlatform() !== 'web' && Capacitor.isPluginAvailable('Geolocation')) {
        const position = await Geolocation.getCurrentPosition({
          enableHighAccuracy: true,
          timeout: 20000,
        });

        return {
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          accuracy: position.coords.accuracy ?? null,
          speed: position.coords.speed ?? null,
          timestamp: position.timestamp ?? Date.now(),
        };
      }

      if (typeof navigator !== 'undefined' && navigator.geolocation) {
        return await new Promise<LocationSample>((resolve) => {
          navigator.geolocation.getCurrentPosition(
            (position) => {
              resolve({
                latitude: position.coords.latitude,
                longitude: position.coords.longitude,
                accuracy: position.coords.accuracy ?? null,
                speed: position.coords.speed ?? null,
                timestamp: position.timestamp || Date.now(),
              });
            },
            (error) => {
              console.error('GPS Error:', error);
              resolve(fallback());
            },
            {
              enableHighAccuracy: true,
              maximumAge: 15000,
              timeout: 20000,
            }
          );
        });
      }
    } catch (error) {
      console.error('Error retrieving current location:', error);
    }

    return fallback();
  };

  const handleClockIn = async () => {
    if (user.role === 'superuser') {
      toast({
        title: "Clock in unavailable",
        description: "Superusers can view records but cannot clock in.",
        variant: "destructive",
      });
      return;
    }

    if (requiresOdometer) {
      const odometerValue = Number(odometerKm);
      if (!odometerValue || odometerValue <= 0) {
        toast({
          title: "Odometer required",
          description: "Please enter a valid odometer reading before clocking in.",
          variant: "destructive",
        });
        return;
      }
      if (!odometerPhoto) {
        toast({
          title: "Photo required",
          description: "Please attach an odometer photo before clocking in.",
          variant: "destructive",
        });
        return;
      }
    }

    // Show immediate feedback
    toast({
      title: "Clocking in...",
      description: "Processing your clock in",
    });

    try {
      console.log('Starting clock in process for user:', user.id);
      const clockInTime = new Date();
      console.log('Clock in time:', clockInTime.toISOString());

      let odometerUpload: { url: string; path: string; value: number } | null = null;
      if (requiresOdometer && odometerPhoto && user.agencyId) {
        setOdometerUploading(true);
        const extension = odometerPhoto.name.split('.').pop() || 'jpg';
        const fileName = `odometer-${Date.now()}.${extension}`;
        const path = `agency-${user.agencyId}/user-${user.id}`;
        const upload = await uploadFile({
          bucket: 'assets',
          path,
          file: odometerPhoto,
          fileName,
        });

        if (!upload.success || !upload.url) {
          throw new Error(upload.error || 'Failed to upload odometer photo');
        }

        odometerUpload = {
          url: upload.url,
          path: `${path}/${fileName}`,
          value: Number(odometerKm),
        };
      }
      
      // Get location with fallback
      console.log('Getting location...');
      let location: LocationSample;
      try {
        location = await getCurrentLocation();
      } catch (locationError) {
        console.error('Failed to acquire location during clock-in:', locationError);
        location = {
          latitude: 28.6139 + Math.random() * 0.01,
          longitude: 77.2090 + Math.random() * 0.01,
          accuracy: null,
          speed: null,
          timestamp: Date.now(),
        };
      }
      
      console.log('Location result:', location);
      
      const insertData = {
        agency_id: user.agencyId,
        user_id: user.id,
        clock_in_time: clockInTime.toISOString(),
        clock_in_latitude: location.latitude,
        clock_in_longitude: location.longitude,
        date: clockInTime.toISOString().split('T')[0]
      };
      
      console.log('Inserting data:', insertData);
      
      const { data, error } = await supabase
        .from('time_tracking')
        .insert([insertData])
        .select()
        .single();

      console.log('Database response - data:', data, 'error:', error);

      if (error) {
        console.error('Database error details:', error);
        throw error;
      }

      const transformedRecord = transformTimeRecord(data);
      console.log('Transformed record:', transformedRecord);

      if (odometerUpload && user.agencyId) {
        const { data: odometerData, error: odometerError } = await supabase
          .from('time_tracking_odometer_entries')
          .insert([
            {
              time_tracking_id: data.id,
              agency_id: user.agencyId,
              user_id: user.id,
              odometer_km: odometerUpload.value,
              photo_url: odometerUpload.url,
              photo_path: odometerUpload.path,
            },
          ])
          .select()
          .single();

        if (odometerError) {
          console.error('Error saving odometer entry:', odometerError);
        } else if (odometerData) {
          transformedRecord.odometerEntry = {
            id: odometerData.id,
            timeTrackingId: odometerData.time_tracking_id,
            agencyId: odometerData.agency_id,
            userId: odometerData.user_id,
            odometerKm: Number(odometerData.odometer_km),
            photoUrl: odometerData.photo_url,
            photoPath: odometerData.photo_path,
            createdAt: new Date(odometerData.created_at),
          };
        }
      }

      const { data: routeData, error: routeError } = await supabase
        .from('time_tracking_route_points')
        .insert([
          {
            time_tracking_id: data.id,
            latitude: location.latitude,
            longitude: location.longitude,
            accuracy: location.accuracy,
            speed: location.speed,
            recorded_at: new Date(location.timestamp).toISOString(),
          },
        ])
        .select()
        .single();

      if (routeError) {
        console.error('Error storing initial route point:', routeError);
      } else if (routeData) {
        const initialRoutePoint: TimeTrackingRoutePoint = {
          id: routeData.id,
          timeTrackingId: routeData.time_tracking_id,
          latitude: routeData.latitude,
          longitude: routeData.longitude,
          accuracy: routeData.accuracy,
          speed: routeData.speed,
          recordedAt: new Date(routeData.recorded_at),
        };
        transformedRecord.routePoints = [initialRoutePoint];
        lastRecordedPointRef.current = {
          latitude: routeData.latitude,
          longitude: routeData.longitude,
        };
        lastRoutePersistRef.current = new Date(routeData.recorded_at).getTime();
      } else {
        transformedRecord.routePoints = [];
        lastRecordedPointRef.current = {
          latitude: location.latitude,
          longitude: location.longitude,
        };
        lastRoutePersistRef.current = location.timestamp;
      }

      setTodayRecord(transformedRecord);
      setIsClockedIn(true);

      setOdometerKm('');
      setOdometerPhoto(null);
      
      // Refresh records in background
      fetchTimeRecords();
      
      toast({
        title: "Success",
        description: "Clocked in successfully",
      });
      
    } catch (error) {
      console.error('Error clocking in:', error);
      console.error('Error details:', {
        message: error.message,
        code: error.code,
        details: error.details,
        hint: error.hint
      });
      toast({
        title: "Error",
        description: `Failed to clock in: ${error.message || 'Unknown error'}`,
        variant: "destructive",
      });
    } finally {
      setOdometerUploading(false);
    }
  };

  // Clocking out is gated behind the day-end summary: the agent sees what they
  // are signing off before the day closes and cancelling stops being possible.
  const [showDaySummary, setShowDaySummary] = useState(false);

  // The summary is passed in rather than read from state: setState has not
  // landed by the time the dialog hands control straight back here.
  const handleClockOut = async (acknowledgedSummary?: DaySummary) => {
    if (!todayRecord) return;

    if (requiresOdometer) {
      const odometerValue = Number(odometerKm);
      if (!odometerValue || odometerValue <= 0) {
        toast({
          title: "Odometer required",
          description: "Please enter a valid odometer reading before clocking out.",
          variant: "destructive",
        });
        return;
      }

      if (!odometerPhoto) {
        toast({
          title: "Photo required",
          description: "Please attach an odometer photo before clocking out.",
          variant: "destructive",
        });
        return;
      }
    }

    // Show immediate feedback
    toast({
      title: "Clocking out...",
      description: "Processing your clock out",
    });

    try {
      const clockOutTime = new Date();
      const clockInTime = new Date(todayRecord.clockInTime);
      
      // Calculate duration efficiently
      const diffMs = clockOutTime.getTime() - clockInTime.getTime();
      const totalHours = Math.floor(diffMs / (1000 * 60 * 60));
      const totalMinutes = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));
      
      // Get location with fallback
      let location: LocationSample;
      try {
        location = await getCurrentLocation();
      } catch (locationError) {
        console.error('Failed to acquire location during clock-out:', locationError);
        location = {
          latitude: 28.6139 + Math.random() * 0.01,
          longitude: 77.2090 + Math.random() * 0.01,
          accuracy: null,
          speed: null,
          timestamp: Date.now(),
        };
      }
      
      let odometerUpload: { url: string; path: string; value: number } | null = null;
      if (requiresOdometer && odometerPhoto && user.agencyId) {
        setOdometerUploading(true);
        const extension = odometerPhoto.name.split('.').pop() || 'jpg';
        const fileName = `odometer-${Date.now()}.${extension}`;
        const path = `agency-${user.agencyId}/user-${user.id}`;
        const upload = await uploadFile({
          bucket: 'assets',
          path,
          file: odometerPhoto,
          fileName,
        });

        if (!upload.success || !upload.url) {
          throw new Error(upload.error || 'Failed to upload odometer photo');
        }

        odometerUpload = {
          url: upload.url,
          path: `${path}/${fileName}`,
          value: Number(odometerKm),
        };
      }

      // Update database and wait for completion
      const { error } = await supabase
        .from('time_tracking')
        .update({
          clock_out_time: clockOutTime.toISOString(),
          clock_out_latitude: location.latitude,
          clock_out_longitude: location.longitude,
          total_hours: `${totalHours}:${totalMinutes.toString().padStart(2, '0')}:00`,
          // The figures the agent confirmed on the way out, kept as the record.
          summary_acknowledged_at: new Date().toISOString(),
          summary_sales_order_count: acknowledgedSummary?.salesOrderCount ?? null,
          summary_sales_order_value: acknowledgedSummary?.salesOrderValue ?? null,
          summary_invoice_count: acknowledgedSummary?.invoiceCount ?? null,
          summary_invoice_value: acknowledgedSummary?.invoiceValue ?? null,
          summary_visit_count: acknowledgedSummary?.visitCount ?? null,
          summary_cancelled_count: acknowledgedSummary?.cancelledCount ?? null,
        })
        .eq('id', todayRecord.id);
      
      if (error) {
        throw error;
      }

      const { data: routeData, error: routeError } = await supabase
        .from('time_tracking_route_points')
        .insert([
          {
            time_tracking_id: todayRecord.id,
            latitude: location.latitude,
            longitude: location.longitude,
            accuracy: location.accuracy,
            speed: location.speed,
            recorded_at: clockOutTime.toISOString(),
          },
        ])
        .select()
        .single();

      if (routeError) {
        console.error('Error storing final route point:', routeError);
      } else if (routeData) {
        const finalRoutePoint: TimeTrackingRoutePoint = {
          id: routeData.id,
          timeTrackingId: routeData.time_tracking_id,
          latitude: routeData.latitude,
          longitude: routeData.longitude,
          accuracy: routeData.accuracy,
          speed: routeData.speed,
          recordedAt: new Date(routeData.recorded_at),
        };

        setTimeRecords((prev) =>
          prev.map((record) =>
            record.id === todayRecord.id
              ? {
                  ...record,
                  routePoints: [...(record.routePoints ?? []), finalRoutePoint],
                }
              : record
          )
        );
      }

      if (odometerUpload && user.agencyId) {
        const { data: odometerData, error: odometerError } = await supabase
          .from('time_tracking_odometer_entries')
          .insert([
            {
              time_tracking_id: todayRecord.id,
              agency_id: user.agencyId,
              user_id: user.id,
              odometer_km: odometerUpload.value,
              photo_url: odometerUpload.url,
              photo_path: odometerUpload.path,
            },
          ])
          .select()
          .single();

        if (odometerError) {
          console.error('Error saving odometer entry:', odometerError);
        } else if (odometerData) {
          const newOdometerEntry: TimeTrackingOdometerEntry = {
            id: odometerData.id,
            timeTrackingId: odometerData.time_tracking_id,
            agencyId: odometerData.agency_id,
            userId: odometerData.user_id,
            odometerKm: Number(odometerData.odometer_km),
            photoUrl: odometerData.photo_url,
            photoPath: odometerData.photo_path,
            createdAt: new Date(odometerData.created_at),
          };

          setTimeRecords((prev) =>
            prev.map((record) =>
              record.id === todayRecord.id
                ? { ...record, odometerEntry: newOdometerEntry }
                : record
            )
          );
        }
      }

      stopLocationWatch();
      lastRecordedPointRef.current = null;
      lastRoutePersistRef.current = 0;
      
      // Update UI state after successful database update
      setTodayRecord(null);
      setIsClockedIn(false);
      setOdometerKm('');
      setOdometerPhoto(null);
      
      // Refresh the records list to show updated data
      await fetchTimeRecords();
      
      // Also refresh the today check to ensure UI is in sync
      await checkTodayClockIn();
      
      // Final success message
      toast({
        title: "Success",
        description: "Clocked out successfully",
      });
      
    } catch (error) {
      console.error('Error clocking out:', error);
      toast({
        title: "Error",
        description: "Failed to clock out. Please try again.",
        variant: "destructive",
      });
    } finally {
      setOdometerUploading(false);
    }
  };

  const formatDuration = (duration: string) => {
    const parts = duration.split(':');
    const hours = parseInt(parts[0]);
    const minutes = parseInt(parts[1]);
    return `${hours}h ${minutes}m`;
  };

  const calculateDuration = (clockIn: Date, clockOut?: Date) => {
    const endTime = clockOut || new Date();
    const diffMs = endTime.getTime() - clockIn.getTime();
    const hours = Math.floor(diffMs / (1000 * 60 * 60));
    const minutes = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));
    return `${hours}h ${minutes}m`;
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-blue-50 to-indigo-100">
      <div className="max-w-7xl mx-auto p-4 sm:p-6 lg:p-8">
        {/* Modern Header */}
        <div className="relative mb-8">
          <div className="absolute inset-0 bg-gradient-to-r from-blue-600 to-purple-600 rounded-3xl opacity-10"></div>
          <div className="relative p-6 sm:p-8">
            <div>
              <h2 className="text-3xl sm:text-4xl font-bold bg-gradient-to-r from-blue-600 to-purple-600 bg-clip-text text-transparent mb-2">Time Tracking</h2>
              <p className="text-lg text-slate-600 font-medium">Track your work hours with GPS location</p>
            </div>
          </div>
        </div>

        {user.role === 'superuser' && (
          <Card className="bg-white/80 backdrop-blur-sm border border-white/20 shadow-lg rounded-2xl mb-8">
            <CardHeader className="pb-4">
              <CardTitle className="text-lg font-bold text-slate-800">Select Agency</CardTitle>
            </CardHeader>
            <CardContent className="pt-0">
              <Select value={selectedAgencyId || ''} onValueChange={(value) => setSelectedAgencyId(value)}>
                <SelectTrigger className="w-72">
                  <SelectValue placeholder="Select an agency to view records" />
                </SelectTrigger>
                <SelectContent>
                  {agencies.map((agency) => (
                    <SelectItem key={agency.id} value={agency.id}>
                      {agency.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </CardContent>
          </Card>
        )}

        {/* Clock In/Out Card */}
        <Card className="bg-white/80 backdrop-blur-sm border border-white/20 shadow-lg rounded-2xl mb-8">
          <CardHeader className="pb-4">
            <CardTitle className="flex items-center gap-3 text-xl font-bold text-slate-800">
              <div className="bg-blue-100 rounded-full w-12 h-12 flex items-center justify-center">
                <Clock className="h-6 w-6 text-blue-600" />
              </div>
              Today's Time Tracking
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
              <div className="flex-1">
                {user.role === 'superuser' ? (
                  <div className="bg-slate-50 rounded-2xl p-8 text-center border border-slate-200">
                    <div className="bg-slate-100 rounded-full w-16 h-16 flex items-center justify-center mx-auto mb-4">
                      <Clock className="h-8 w-8 text-slate-400" />
                    </div>
                    <p className="text-lg font-medium text-slate-600">Select an agency to view records</p>
                    <p className="text-sm text-slate-500 mt-1">Clock in/out is only available for agency users</p>
                  </div>
                ) : isClockedIn && todayRecord ? (
                  <div className="space-y-4">
                    <div className="bg-gradient-to-r from-green-50 to-emerald-50 rounded-2xl p-6 border border-green-200">
                      <div className="flex items-center gap-3 mb-4">
                        <div className="bg-green-100 rounded-full w-10 h-10 flex items-center justify-center">
                          <Play className="h-5 w-5 text-green-600" />
                        </div>
                        <div>
                          <p className="text-sm font-medium text-green-800">Clocked in at</p>
                          <p className="text-2xl font-bold text-green-900">
                            {todayRecord.clockInTime.toLocaleTimeString()}
                          </p>
                        </div>
                      </div>
                      {currentDuration && (
                        <div className="bg-white/80 rounded-xl p-4 border border-green-100">
                          <p className="text-sm font-medium text-green-700 mb-1">Current Duration</p>
                          <p className="text-3xl font-bold text-green-800">{currentDuration}</p>
                        </div>
                      )}
                    </div>
                    {todayRecord.odometerEntry && (
                      <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200">
                        <div className="flex items-center justify-between gap-4">
                          <div className="flex items-center gap-3">
                            <div className="bg-slate-100 rounded-full w-8 h-8 flex items-center justify-center">
                              <Camera className="h-4 w-4 text-slate-600" />
                            </div>
                            <div>
                              <p className="text-sm font-medium text-slate-700">Odometer</p>
                              <p className="text-sm text-slate-600">{todayRecord.odometerEntry.odometerKm} km</p>
                            </div>
                          </div>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              setImageModalUrl(todayRecord.odometerEntry?.photoUrl || '');
                              setImageModalTitle('Odometer Photo');
                            }}
                          >
                            View Photo
                          </Button>
                        </div>
                      </div>
                    )}
                    {todayRecord.clockInLatitude && (
                      <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200">
                        <div className="flex items-center gap-3">
                          <div className="bg-slate-100 rounded-full w-8 h-8 flex items-center justify-center">
                            <MapPin className="h-4 w-4 text-slate-600" />
                          </div>
                          <div>
                            <p className="text-sm font-medium text-slate-700">Clock-in Location</p>
                            <p className="text-sm text-slate-600 font-mono">
                              {todayRecord.clockInLatitude.toFixed(6)}, {todayRecord.clockInLongitude?.toFixed(6)}
                            </p>
                          </div>
                        </div>
                      </div>
                    )}
                    {requiresOdometer && (
                      <div className="bg-white/80 rounded-2xl p-4 border border-slate-200 text-left space-y-4">
                        <div>
                          <Label>Clock-out Odometer (km)</Label>
                          <Input
                            type="number"
                            min="0"
                            value={odometerKm}
                            onChange={(e) => setOdometerKm(e.target.value)}
                          />
                        </div>
                        <div>
                          <Label>Clock-out Odometer Photo</Label>
                          <Input
                            type="file"
                            accept="image/*"
                            onChange={(e) => setOdometerPhoto(e.target.files?.[0] || null)}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="bg-slate-50 rounded-2xl p-8 text-center border border-slate-200 space-y-6">
                    <div>
                      <div className="bg-slate-100 rounded-full w-16 h-16 flex items-center justify-center mx-auto mb-4">
                        <Clock className="h-8 w-8 text-slate-400" />
                      </div>
                      <p className="text-lg font-medium text-slate-600">Not clocked in yet today</p>
                      <p className="text-sm text-slate-500 mt-1">Start tracking your time to begin</p>
                    </div>
                    {requiresOdometer && (
                      <div className="bg-white/80 rounded-2xl p-4 border border-slate-200 text-left space-y-4">
                        <div>
                          <Label>Odometer Reading (km)</Label>
                          <Input
                            type="number"
                            min="0"
                            value={odometerKm}
                            onChange={(e) => setOdometerKm(e.target.value)}
                          />
                        </div>
                        <div>
                          <Label>Odometer Photo</Label>
                          <Input
                            type="file"
                            accept="image/*"
                            onChange={(e) => setOdometerPhoto(e.target.files?.[0] || null)}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
              
              <div className="flex flex-col gap-3 lg:w-48">
                {user.role !== 'superuser' && !isClockedIn ? (
                  <Button 
                    onClick={handleClockIn} 
                    disabled={clockInDisabled || odometerUploading}
                    className="group h-16 bg-gradient-to-r from-green-600 to-emerald-600 hover:from-green-700 hover:to-emerald-700 text-white font-semibold rounded-2xl shadow-lg hover:shadow-xl transition-all duration-300 transform hover:scale-105 disabled:opacity-60 disabled:cursor-not-allowed"
                  >
                    <div className="flex flex-col items-center gap-1 group-hover:scale-105 transition-transform duration-200">
                      <Play className="h-6 w-6" />
                      <span>{odometerUploading ? 'Uploading...' : 'Clock In'}</span>
                    </div>
                  </Button>
                ) : user.role !== 'superuser' ? (
                  <Button 
                    onClick={() => setShowDaySummary(true)} 
                    disabled={clockOutDisabled || odometerUploading}
                    className="group h-16 bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-700 hover:to-rose-700 text-white font-semibold rounded-2xl shadow-lg hover:shadow-xl transition-all duration-300 transform hover:scale-105 disabled:opacity-60 disabled:cursor-not-allowed"
                  >
                    <div className="flex flex-col items-center gap-1 group-hover:scale-105 transition-transform duration-200">
                      <Square className="h-6 w-6" />
                      <span>{odometerUploading ? 'Uploading...' : 'Clock Out'}</span>
                    </div>
                  </Button>
                ) : null}
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Date Filter */}
        <div className="bg-white/70 backdrop-blur-sm rounded-2xl p-6 shadow-lg border border-white/20 mb-8">
          <div className="flex items-center gap-4">
            <div className="bg-blue-100 rounded-full w-10 h-10 flex items-center justify-center">
              <Calendar className="h-5 w-5 text-blue-600" />
            </div>
            <div>
              <Label className="text-base font-semibold text-slate-700 mb-2 block">Filter by Date</Label>
              <Input
                type="date"
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                className="h-12 w-64 text-base bg-white/90 border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all duration-200"
              />
            </div>
          </div>
        </div>

        {/* Time Records */}
        <div className="space-y-6">
          {timeRecords.length === 0 ? (
            <div className="bg-white/70 backdrop-blur-sm rounded-2xl p-12 text-center shadow-lg border border-white/20">
              <div className="bg-gradient-to-br from-blue-100 to-purple-100 rounded-full w-24 h-24 flex items-center justify-center mx-auto mb-6">
                <Clock className="h-12 w-12 text-blue-600" />
              </div>
              <h3 className="text-2xl font-bold text-slate-800 mb-3">No time records found</h3>
              <p className="text-slate-600 text-lg">No time tracking records for the selected date</p>
            </div>
          ) : (
            timeRecords.map((record) => (
              <Card key={record.id} className="group bg-white/80 backdrop-blur-sm border border-white/20 shadow-lg hover:shadow-xl rounded-2xl transition-all duration-300 transform hover:scale-[1.02]">
                <CardContent className="p-6">
                  <div className="flex flex-col lg:flex-row lg:items-center gap-6">
                    <div className="flex-1 space-y-4">
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                        <div className="bg-blue-50 rounded-xl p-4 border border-blue-100">
                          <div className="flex items-center gap-3">
                            <div className="bg-blue-100 rounded-full w-10 h-10 flex items-center justify-center">
                              <Play className="h-5 w-5 text-blue-600" />
                            </div>
                            <div>
                              <p className="text-sm font-medium text-blue-700">Clock In</p>
                              <p className="text-xl font-bold text-blue-900">
                                {record.clockInTime.toLocaleTimeString()}
                              </p>
                            </div>
                          </div>
                        </div>
                        
                        {record.clockOutTime ? (
                          <div className="bg-red-50 rounded-xl p-4 border border-red-100">
                            <div className="flex items-center gap-3">
                              <div className="bg-red-100 rounded-full w-10 h-10 flex items-center justify-center">
                                <Square className="h-5 w-5 text-red-600" />
                              </div>
                              <div>
                                <p className="text-sm font-medium text-red-700">Clock Out</p>
                                <p className="text-xl font-bold text-red-900">
                                  {record.clockOutTime.toLocaleTimeString()}
                                </p>
                              </div>
                            </div>
                          </div>
                        ) : (
                          <div className="bg-green-50 rounded-xl p-4 border border-green-100 flex items-center justify-center">
                            <Badge className="bg-gradient-to-r from-green-500 to-emerald-500 text-white font-medium px-4 py-2 rounded-full text-base">
                              Currently Active
                            </Badge>
                          </div>
                        )}
                        
                        <div className="bg-purple-50 rounded-xl p-4 border border-purple-100">
                          <div className="flex items-center gap-3">
                            <div className="bg-purple-100 rounded-full w-10 h-10 flex items-center justify-center">
                              <Clock className="h-5 w-5 text-purple-600" />
                            </div>
                            <div>
                              <p className="text-sm font-medium text-purple-700">Duration</p>
                              <p className="text-xl font-bold text-purple-900">
                                {record.totalHours 
                                  ? formatDuration(record.totalHours) 
                                  : calculateDuration(record.clockInTime, record.clockOutTime)
                                }
                              </p>
                            </div>
                          </div>
                        </div>
                      </div>
                      
                      <div className="flex flex-col sm:flex-row gap-4">
                        {record.clockInLatitude && (
                          <div className="bg-slate-50 rounded-xl p-4 border border-slate-200 flex-1">
                            <div className="flex items-center gap-2 mb-2">
                              <div className="bg-slate-100 rounded-full w-6 h-6 flex items-center justify-center">
                                <MapPin className="h-3 w-3 text-slate-600" />
                              </div>
                              <span className="text-sm font-medium text-slate-700">Clock-in Location</span>
                            </div>
                            <p className="text-sm text-slate-600 font-mono">
                              {record.clockInLatitude.toFixed(6)}, {record.clockInLongitude?.toFixed(6)}
                            </p>
                          </div>
                        )}
                        {record.clockOutLatitude && (
                          <div className="bg-slate-50 rounded-xl p-4 border border-slate-200 flex-1">
                            <div className="flex items-center gap-2 mb-2">
                              <div className="bg-slate-100 rounded-full w-6 h-6 flex items-center justify-center">
                                <MapPin className="h-3 w-3 text-slate-600" />
                              </div>
                              <span className="text-sm font-medium text-slate-700">Clock-out Location</span>
                            </div>
                            <p className="text-sm text-slate-600 font-mono">
                              {record.clockOutLatitude.toFixed(6)}, {record.clockOutLongitude?.toFixed(6)}
                            </p>
                          </div>
                        )}
                        {record.routePoints && record.routePoints.length > 0 && (
                          <div className="bg-blue-50 rounded-xl p-4 border border-blue-100 flex-1">
                            <div className="flex items-center gap-2 mb-2">
                              <div className="bg-blue-100 rounded-full w-6 h-6 flex items-center justify-center">
                                <MapPin className="h-3 w-3 text-blue-600" />
                              </div>
                              <span className="text-sm font-medium text-blue-700">Route Points Captured</span>
                            </div>
                            <p className="text-sm text-blue-700 font-semibold">
                              {record.routePoints.length} GPS updates tracked during this shift
                            </p>
                          </div>
                        )}
                        {record.odometerEntry && (
                          <div className="bg-slate-50 rounded-xl p-4 border border-slate-200 flex-1">
                            <div className="flex items-center justify-between gap-3">
                              <div className="flex items-center gap-2">
                                <div className="bg-slate-100 rounded-full w-6 h-6 flex items-center justify-center">
                                  <Camera className="h-3 w-3 text-slate-600" />
                                </div>
                                <div>
                                  <span className="text-sm font-medium text-slate-700">Odometer</span>
                                  <p className="text-sm text-slate-600">{record.odometerEntry.odometerKm} km</p>
                                </div>
                              </div>
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                  setImageModalUrl(record.odometerEntry?.photoUrl || '');
                                  setImageModalTitle('Odometer Photo');
                                }}
                              >
                                View Photo
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </CardContent>
              </Card>
            ))
          )}
        </div>
      </div>
      <ImageModal
        isOpen={Boolean(imageModalUrl)}
        onClose={() => setImageModalUrl(null)}
        imageUrl={imageModalUrl || ''}
        title={imageModalTitle}
      />
    <DayEndSummaryDialog
        open={showDaySummary}
        user={user}
        onClose={() => setShowDaySummary(false)}
        onAcknowledge={async (summary) => {
          setShowDaySummary(false);
          await handleClockOut(summary);
        }}
      />
    </div>
  );
};

export default TimeTracking;
