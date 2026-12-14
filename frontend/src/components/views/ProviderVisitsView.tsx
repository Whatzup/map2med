import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { ApiError, isServiceUnavailableError } from '../../api/client';
import { useCareX } from '../../context/CareXContext';
import { Booking } from '../../types/carex';
import { VisitDetailsModal } from '../modals/VisitDetailsModal';
import { ServiceIcon } from '../ServiceIcon';
import {
  Activity,
  AlertTriangle,
  Calendar,
  Check,
  CheckCircle2,
  ClipboardList,
  Clock,
  FileCheck,
  KeyRound,
  MapPin,
  RefreshCw,
  Search,
  ShieldCheck,
  Stethoscope,
  Timer,
  Truck,
  X,
  XCircle,
} from 'lucide-react';

export const ProviderVisitsView: React.FC = () => {
  const {
    providers,
    bookings,
    activeProviderId,
    isLoggedIn,
    isAuthResolved,
    authenticatedRole,
    isLoadingDb,
    dbError,
    refreshData,
    openAuthModal,
    fetchProviderVisits,
    getCachedProviderVisits,
    invalidateProviderVisitsCache,
    fetchVisitDetail,
    updateBookingStatus,
    verifyOtpAndStartService,
    verifyCheckoutOtpAndComplete,
    completeBookingByProvider,
    startActiveBookingJourney,
    markActiveBookingArrived,
    fetchIncomingRequestsForProvider,
    respondToBookingRequest,
    subscribeRealtimeEvent,
    isRealtimeConnected,
    showToast,
  } = useCareX();

  const isProviderSession = Boolean(
    isLoggedIn && (authenticatedRole === 'provider' || authenticatedRole === 'admin')
  );
  const currentProvider = isProviderSession
    ? providers.find((p) => p.id === activeProviderId) || null
    : null;

  const [visitFilterTab, setVisitFilterTab] = useState<'active' | 'completed' | 'cancelled'>('active');
  const [visitSearchQuery, setVisitSearchQuery] = useState('');

  const initialCached = currentProvider?.id
    ? getCachedProviderVisits(currentProvider.id, 'active', '')
    : null;

  const [visits, setVisits] = useState<Booking[]>(() => initialCached?.visits || []);
  const [counts, setCounts] = useState<{ active: number; completed: number; cancelled: number; all: number }>(
    () => initialCached?.counts || { active: 0, completed: 0, cancelled: 0, all: 0 }
  );
  const [totalEarningsMonth, setTotalEarningsMonth] = useState<number>(
    () => initialCached?.totalEarningsMonth || 0
  );
  const [isLoadingVisits, setIsLoadingVisits] = useState<boolean>(() => !initialCached);
  const [isRefreshingBg, setIsRefreshingBg] = useState<boolean>(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [authErrorNotice, setAuthErrorNotice] = useState<boolean>(false);

  const [selectedBookingForDetail, setSelectedBookingForDetail] = useState<Booking | null>(null);
  const [isLoadingDetail, setIsLoadingDetail] = useState<boolean>(false);

  const [otpModalBooking, setOtpModalBooking] = useState<Booking | null>(null);
  const [enteredOtp, setEnteredOtp] = useState('');
  const [otpError, setOtpError] = useState('');

  const [checkoutOtpModalBooking, setCheckoutOtpModalBooking] = useState<Booking | null>(null);
  const [enteredCheckoutOtp, setEnteredCheckoutOtp] = useState('');
  const [checkoutOtpError, setCheckoutOtpError] = useState('');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const [incomingRequests, setIncomingRequests] = useState<any[]>([]);
  const [isRespondingRequest, setIsRespondingRequest] = useState(false);

  const hasActiveTimedVisit = visits.some((v) => {
    const st = (v.status || '').toLowerCase();
    return Boolean(v.serviceStartedAt) && (st === 'in_progress' || st === 'service_started' || st === 'awaiting_completion_confirmation');
  });

  useEffect(() => {
    if (!hasActiveTimedVisit) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasActiveTimedVisit]);

  const formatDurationHms = (startedAt?: string | null, endedAt?: string | null) => {
    if (!startedAt) return null;
    const startMs = Date.parse(startedAt);
    if (Number.isNaN(startMs)) return null;
    const endMs = endedAt ? Date.parse(endedAt) : nowMs;
    const totalSec = Math.max(0, Math.floor(((Number.isNaN(endMs) ? nowMs : endMs) - startMs) / 1000));
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  };

  const loadVisits = useCallback(
    async (silent: boolean = false) => {
      if (!isAuthResolved || !currentProvider?.id) {
        setIsLoadingVisits(false);
        return;
      }
      if (!silent) {
        setIsLoadingVisits(true);
      } else {
        setIsRefreshingBg(true);
      }
      try {
        const res = await fetchProviderVisits(currentProvider.id, visitFilterTab, visitSearchQuery);
        setVisits(res.visits);
        setCounts(res.counts);
        setTotalEarningsMonth(res.totalEarningsMonth);
        setFetchError(null);
        setAuthErrorNotice(false);
      } catch (err: any) {
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
          setFetchError(null);
          setAuthErrorNotice(true);
        } else if (isServiceUnavailableError(err)) {
          setFetchError(err?.message || 'Database Connection Error / Service Unavailable');
        } else {
          setFetchError(null);
          showToast('Visits Load Notice', err?.message || 'Unable to load visits.', 'warning');
        }
      } finally {
        setIsLoadingVisits(false);
        setIsRefreshingBg(false);
      }
    },
    [isAuthResolved, currentProvider?.id, visitFilterTab, visitSearchQuery, fetchProviderVisits, showToast]
  );

  useEffect(() => {
    if (!isAuthResolved) return;
    if (!currentProvider?.id) {
      setIsLoadingVisits(false);
      return;
    }
    setAuthErrorNotice(false);
    const cached = getCachedProviderVisits(currentProvider.id, visitFilterTab, visitSearchQuery);
    if (cached) {
      setVisits(cached.visits);
      setCounts(cached.counts);
      setTotalEarningsMonth(cached.totalEarningsMonth);
      setIsLoadingVisits(false);
      loadVisits(true);
    } else {
      loadVisits(false);
    }
  }, [isAuthResolved, currentProvider?.id, visitFilterTab, visitSearchQuery, getCachedProviderVisits, loadVisits]);

  const providerBookingsSig = useMemo(() => {
    if (!currentProvider?.id) return '';
    return bookings
      .filter((b) => b.providerId === currentProvider.id || b.status === 'requested')
      .map((b) => `${b.id}:${b.status}:${b.requestExpiresAt || ''}:${b.isCompletedByProvider ? '1' : '0'}`)
      .join('|');
  }, [bookings, currentProvider?.id]);

  const prevBookingsSigRef = useRef<string>(providerBookingsSig);

  useEffect(() => {
    if (prevBookingsSigRef.current !== providerBookingsSig) {
      prevBookingsSigRef.current = providerBookingsSig;
      if (isAuthResolved && currentProvider?.id) {
        invalidateProviderVisitsCache(currentProvider.id);
        loadVisits(true);
      }
    }
  }, [providerBookingsSig, isAuthResolved, currentProvider?.id, invalidateProviderVisitsCache, loadVisits]);

  const wasWsConnectedRef = useRef<boolean>(isRealtimeConnected);

  const checkIncoming = useCallback(async () => {
    if (!isAuthResolved || !currentProvider?.id) return;
    try {
      const reqs = await fetchIncomingRequestsForProvider(currentProvider.id);
      setIncomingRequests(Array.isArray(reqs) ? reqs : []);
    } catch {
      // Keep current offers untouched if snapshot fetch fails transiently
    }
  }, [isAuthResolved, currentProvider?.id, fetchIncomingRequestsForProvider]);

  useEffect(() => {
    if (!isAuthResolved || !currentProvider?.id) return;
    checkIncoming();

    const countdownInterval = setInterval(() => {
      setIncomingRequests((prev) =>
        prev
          .map((r) => ({ ...r, remainingSeconds: Math.max(0, Number(r.remainingSeconds || 0) - 1) }))
          .filter((r) => r.remainingSeconds > 0)
      );
    }, 1000);

    return () => {
      clearInterval(countdownInterval);
    };
  }, [isAuthResolved, currentProvider?.id, checkIncoming]);

  useEffect(() => {
    const reconnected = !wasWsConnectedRef.current && isRealtimeConnected;
    wasWsConnectedRef.current = isRealtimeConnected;
    if (reconnected && currentProvider?.id) {
      checkIncoming();
      invalidateProviderVisitsCache(currentProvider.id);
      loadVisits(true);
    }
  }, [isRealtimeConnected, currentProvider?.id, checkIncoming, invalidateProviderVisitsCache, loadVisits]);

  useEffect(() => {
    if (!currentProvider?.id) return;
    const providerId = currentProvider.id;
    return subscribeRealtimeEvent((event) => {
      if ((event.type === 'dispatch_offer' || event.type === 'dispatch_rerouted') && event.providerId === providerId && event.requestId) {
        const remaining = Number(event.remainingSeconds ?? event.expiresInSeconds ?? 20);
        if (remaining <= 0) return;
        const incomingOffer = {
          requestId: event.requestId,
          bookingId: event.bookingId || event.booking?.id,
          attemptNumber: event.attemptNumber || 1,
          passNumber: event.passNumber || 1,
          remainingSeconds: remaining,
          expiresAt: event.expiresAt,
          serviceName: event.serviceName || event.booking?.serviceName || 'Home Healthcare Visit',
          patientName: event.patientName || event.booking?.patientName || 'Patient',
          deliveryAddress: event.deliveryAddress || event.booking?.patientAddress || '',
          totalAmount: event.totalAmount ?? event.booking?.totalAmount ?? 0,
          timeSlot: event.timeSlot || event.booking?.timeSlot || 'Immediate',
        };
        setIncomingRequests((prev) => {
          const filtered = prev.filter(
            (r) => r.requestId !== incomingOffer.requestId && r.bookingId !== incomingOffer.bookingId
          );
          return [incomingOffer, ...filtered];
        });
      } else if (
        event.type === 'dispatch_expired' ||
        event.type === 'booking_declined' ||
        event.type === 'booking_accepted' ||
        event.type === 'booking_cancelled' ||
        event.type === 'no_provider_available'
      ) {
        const targetBookingId = event.bookingId || event.booking?.id;
        setIncomingRequests((prev) =>
          prev.filter(
            (r) =>
              (!event.requestId || r.requestId !== event.requestId) &&
              (!targetBookingId || r.bookingId !== targetBookingId)
          )
        );
        if (event.providerId === providerId || event.previousProviderId === providerId) {
          invalidateProviderVisitsCache(providerId);
          loadVisits(true);
        }
      } else if (
        [
          'provider_enroute',
          'provider_arrived',
          'otp_verified',
          'service_started',
          'booking_item_updated',
          'vitals_updated',
          'completion_confirmed',
          'booking_completed',
          'booking_status_updated',
        ].includes(event.type)
      ) {
        if (!event.providerId || event.providerId === providerId) {
          invalidateProviderVisitsCache(providerId);
          loadVisits(true);
        }
      }
    });
  }, [currentProvider?.id, subscribeRealtimeEvent, invalidateProviderVisitsCache, loadVisits]);

  const handleProviderRespond = async (requestId: string, action: 'ACCEPT' | 'DECLINE') => {
    if (!currentProvider?.id) return;
    setIsRespondingRequest(true);
    try {
      await respondToBookingRequest(requestId, action, currentProvider.id);
      setIncomingRequests((prev) => prev.filter((r) => r.requestId !== requestId));
      await refreshData();
      await loadVisits(true);
    } finally {
      setIsRespondingRequest(false);
    }
  };

  const handleOpenVisitDetail = async (job: Booking) => {
    setSelectedBookingForDetail(job);
    if (!currentProvider?.id) return;
    setIsLoadingDetail(true);
    try {
      const fresh = await fetchVisitDetail(job.id, currentProvider.id);
      if (fresh) {
        setSelectedBookingForDetail(fresh);
      }
    } catch {
      // Keep initial row if detail fetch encounters temporary issue
    } finally {
      setIsLoadingDetail(false);
    }
  };

  const handleSaveVitalsFromModal = async (bookingId: string, vitals: NonNullable<Booking['vitalsRecorded']>) => {
    try {
      await updateBookingStatus(bookingId, selectedBookingForDetail?.status || 'in_progress', vitals);
      showToast('Vitals Recorded', 'Clinical vitals saved to MySQL electronic medical record.', 'success');
      await loadVisits(true);
      if (currentProvider?.id) {
        const fresh = await fetchVisitDetail(bookingId, currentProvider.id);
        if (fresh) setSelectedBookingForDetail(fresh);
      }
    } catch (err: any) {
      showToast('Error Recording Vitals', err.message || 'Could not record vitals.', 'error');
    }
  };

  const handleUpdateStatus = async (bookingId: string, status: any) => {
    try {
      if (status === 'completed') {
        const updated = await completeBookingByProvider(bookingId);
        if (updated) {
          setSelectedBookingForDetail((prev) => (prev && prev.id === bookingId ? updated : prev));
        }
      } else {
        await updateBookingStatus(bookingId, status);
        setSelectedBookingForDetail((prev) => (prev && prev.id === bookingId ? { ...prev, status } : prev));
      }
      await loadVisits(true);
    } catch (err: any) {
      showToast('Status Update Error', err.message || 'Could not update status.', 'error');
    }
  };

  const activeError = fetchError || dbError;

  if (activeError) {
    return (
      <div className="min-h-screen bg-[#f6f8f7] text-slate-800 py-14 px-4 flex flex-col items-center justify-center text-center">
        <div className="p-6 rounded-2xl bg-white border border-rose-200 text-slate-900 max-w-md shadow-2xs space-y-4">
          <div className="w-12 h-12 rounded-xl bg-rose-50 border border-rose-200 text-rose-600 flex items-center justify-center mx-auto">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <h2 className="text-base font-extrabold font-heading text-slate-900">
            Database Connection Error / Service Unavailable
          </h2>
          <p className="text-xs text-slate-500 leading-relaxed">
            Unable to load live visit records from Hostinger MySQL. Offline mock data is disabled to ensure clinical data accuracy.
          </p>
          <button
            type="button"
            onClick={async () => {
              await refreshData();
              await loadVisits(false);
            }}
            className="w-full min-h-[44px] py-2.5 px-4 bg-[#084d3e] hover:bg-[#063f33] text-white font-bold rounded-xl text-xs shadow-2xs transition-all cursor-pointer flex items-center justify-center gap-2 active:scale-[0.98]"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Retry Database Connection</span>
          </button>
        </div>
      </div>
    );
  }

  if (!isAuthResolved || (isProviderSession && isLoadingDb && !currentProvider)) {
    return (
      <div className="min-h-screen bg-[#f6f8f7] text-slate-800 py-14 px-4 flex flex-col items-center justify-center text-center">
        <div className="p-6 rounded-2xl bg-white border border-slate-200/80 text-slate-900 max-w-md shadow-2xs space-y-4">
          <div className="w-12 h-12 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center mx-auto">
            <ClipboardList className="w-6 h-6" />
          </div>
          <h2 className="text-base font-extrabold font-heading text-slate-900">Loading Clinician Visits...</h2>
          <p className="text-xs text-slate-500 leading-relaxed">
            Synchronizing your practitioner profile and visit queue with MySQL.
          </p>
        </div>
      </div>
    );
  }

  if (!currentProvider || authErrorNotice) {
    return (
      <div className="min-h-screen bg-[#f6f8f7] text-slate-800 py-16 px-4 flex flex-col items-center justify-center text-center">
        <div className="p-6 rounded-2xl bg-white border border-slate-200/80 text-slate-900 max-w-md shadow-2xs space-y-4">
          <div className="w-12 h-12 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center mx-auto">
            <Stethoscope className="w-6 h-6" />
          </div>
          <h2 className="text-base font-extrabold font-heading text-slate-900">
            Provider Sign In Required
          </h2>
          <p className="text-xs text-slate-500 leading-relaxed">
            {isLoggedIn && authenticatedRole === 'patient'
              ? 'You are currently signed in as a Patient. Please sign in with a Care Provider account to view assigned visits and dispatch offers.'
              : 'Your clinician session is signed out or expired. Please sign in to load your live visits and dispatch queue.'}
          </p>
          <div className="space-y-2">
            <button
              type="button"
              onClick={() => openAuthModal('provider', 'login')}
              className="w-full min-h-[44px] py-2.5 px-4 bg-[#084d3e] hover:bg-[#063f33] text-white font-bold rounded-xl text-xs shadow-2xs transition-all cursor-pointer active:scale-[0.98]"
            >
              Sign In as Care Provider
            </button>
            <button
              type="button"
              onClick={() => openAuthModal('provider', 'signup')}
              className="w-full min-h-[44px] py-2.5 px-4 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 border border-emerald-200 font-bold rounded-xl text-xs shadow-2xs transition-all cursor-pointer active:scale-[0.98]"
            >
              Register as Care Provider
            </button>
          </div>
        </div>
      </div>
    );
  }

  const getDispatchOutcomeBadge = (job: Booking) => {
    const outcome = (job.dispatchOutcome || '').toLowerCase();
    if (outcome === 'declined') {
      return (
        <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-lg bg-rose-100 text-rose-800 border border-rose-200">
          Provider Declined
        </span>
      );
    }
    if (outcome === 'timed_out') {
      return (
        <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-lg bg-amber-100 text-amber-800 border border-amber-200">
          20s Timed Out
        </span>
      );
    }
    if (outcome === 'patient_cancelled' || (job.cancelledBy || '').toLowerCase() === 'patient') {
      return (
        <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-lg bg-rose-100 text-rose-800 border border-rose-200">
          Patient Cancelled
        </span>
      );
    }
    return (
      <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-lg bg-rose-100 text-rose-800 border border-rose-200">
        Cancelled
      </span>
    );
  };

  return (
    <div className="min-h-screen bg-[#f6f8f7] text-slate-800 py-5 px-3.5 sm:px-6 lg:px-8 pb-28">
      <div className="max-w-5xl mx-auto space-y-4">
        {/* Page Header */}
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-2xs flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center shrink-0">
              <ClipboardList className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h1 className="text-base sm:text-lg font-extrabold font-heading text-slate-900 truncate">
                My Visits &amp; Dispatch Queue
              </h1>
              <p className="text-[11px] text-slate-500 font-medium truncate">
                {currentProvider.name} · Live MySQL lifecycle &amp; OTP verification
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              if (currentProvider?.id) invalidateProviderVisitsCache(currentProvider.id);
              loadVisits(false);
            }}
            className="min-h-[42px] px-3.5 py-2 rounded-xl bg-slate-50 hover:bg-emerald-50 border border-slate-200 hover:border-emerald-300 text-xs font-bold text-slate-700 hover:text-emerald-800 flex items-center gap-1.5 cursor-pointer transition-all shrink-0"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${isLoadingVisits || isRefreshingBg ? 'animate-spin text-emerald-700' : ''}`}
            />
            <span className="hidden sm:inline">Sync</span>
          </button>
        </div>

        {/* INCOMING 20-SECOND VISIT REQUESTS BANNER */}
        {incomingRequests.length > 0 && (
          <div className="space-y-3">
            {incomingRequests.map((req) => (
              <div
                key={req.requestId}
                className="bg-gradient-to-r from-[#073b34] to-[#0a4a40] text-white p-4 sm:p-5 rounded-2xl shadow-md border border-emerald-700/80 relative overflow-hidden"
              >
                <div className="absolute top-0 inset-x-0 bg-black/25 h-2">
                  <div
                    className="bg-emerald-400 h-full transition-all duration-1000 ease-linear"
                    style={{ width: `${Math.min(100, Math.max(0, (req.remainingSeconds / 20) * 100))}%` }}
                  />
                </div>

                <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 mt-2">
                  <div className="space-y-1.5 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="px-2 py-0.5 rounded-lg text-[10px] font-bold uppercase bg-emerald-500/20 border border-emerald-300/40 text-emerald-100">
                        Urgent Offer #{req.attemptNumber || 1}
                      </span>
                      <span className="flex items-center gap-1.5 font-mono-num text-xs font-extrabold text-amber-200 bg-black/30 px-2.5 py-0.5 rounded-lg border border-amber-300/40">
                        <Timer className="w-3.5 h-3.5 text-amber-300" />
                        00:{String(req.remainingSeconds).padStart(2, '0')}
                      </span>
                    </div>

                    <h3 className="text-base font-extrabold font-heading tracking-tight text-white">
                      {req.serviceName}
                    </h3>

                    <div className="grid grid-cols-2 gap-2 text-xs text-emerald-100 font-medium">
                      <div className="truncate">
                        <p className="truncate">
                          <strong className="text-white">{req.patientName}</strong>
                        </p>
                        <p className="truncate text-[11px]">{req.deliveryAddress}</p>
                      </div>
                      <div>
                        <p className="font-mono-num">
                          Total: <strong className="text-white text-sm font-extrabold">₹{req.totalAmount}</strong>
                        </p>
                        <p className="truncate text-[11px]">{req.timeSlot}</p>
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 md:flex items-center gap-2 shrink-0 w-full md:w-auto">
                    <button
                      type="button"
                      disabled={isRespondingRequest}
                      onClick={() => handleProviderRespond(req.requestId, 'DECLINE')}
                      className="min-h-[44px] px-4 py-2 bg-white/10 hover:bg-white/20 border border-white/25 text-white rounded-xl text-xs font-bold transition-all cursor-pointer disabled:opacity-50"
                    >
                      Decline
                    </button>
                    <button
                      type="button"
                      disabled={isRespondingRequest}
                      onClick={() => handleProviderRespond(req.requestId, 'ACCEPT')}
                      className="min-h-[44px] px-4 py-2 bg-white hover:bg-emerald-50 text-[#073b34] font-extrabold rounded-xl text-xs shadow-md transition-all cursor-pointer flex items-center justify-center gap-1.5 active:scale-[0.97] disabled:opacity-50"
                    >
                      <Check className="w-3.5 h-3.5 stroke-[3] text-emerald-700" />
                      <span>Accept (00:{String(req.remainingSeconds).padStart(2, '0')})</span>
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* VISIT METRICS BAR: Strict 2-Col Mobile / 3-Col Desktop */}
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 sm:gap-3">
          <div className="bg-white p-3.5 sm:p-4 rounded-2xl border border-slate-200/80 shadow-2xs space-y-1">
            <span className="text-[10px] font-bold uppercase text-slate-400 tracking-wider block">Active Visits</span>
            <p className="text-xl font-extrabold text-slate-900 font-mono-num">{counts.active}</p>
            <span className="text-[10.5px] text-emerald-700 font-medium block">Ongoing dispatches</span>
          </div>

          <div className="bg-white p-3.5 sm:p-4 rounded-2xl border border-slate-200/80 shadow-2xs space-y-1">
            <span className="text-[10px] font-bold uppercase text-slate-400 tracking-wider block">Completed</span>
            <p className="text-xl font-extrabold text-emerald-800 font-mono-num">{counts.completed}</p>
            <span className="text-[10.5px] text-slate-500 font-medium block">OTP &amp; vitals verified</span>
          </div>

          <div className="bg-white p-3.5 sm:p-4 rounded-2xl border border-slate-200/80 shadow-2xs space-y-1 col-span-2 sm:col-span-1">
            <span className="text-[10px] font-bold uppercase text-slate-400 tracking-wider block">Earnings</span>
            <p className="text-xl font-extrabold text-slate-900 font-mono-num">
              ₹{totalEarningsMonth.toLocaleString()}
            </p>
            <span className="text-[10.5px] text-slate-500 font-medium block">Verified payout total</span>
          </div>
        </div>

        {/* SEGMENTED FILTER TABS + SEARCH + VISITS LIST */}
        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-4 space-y-3.5">
          {/* Top Segmented Filter Tabs */}
          <div className="grid grid-cols-3 gap-1 bg-slate-100 p-1 rounded-xl">
            {[
              { id: 'active', label: `Active (${counts.active})` },
              { id: 'completed', label: `Complete (${counts.completed})` },
              { id: 'cancelled', label: `Cancelled (${counts.cancelled})` },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setVisitFilterTab(tab.id as any)}
                className={`min-h-[42px] py-2 px-2 rounded-lg text-[11px] sm:text-xs font-bold transition-all cursor-pointer ${
                  visitFilterTab === tab.id ? 'bg-[#084d3e] text-white shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Search Input */}
          <div className="relative w-full">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
            <input
              type="text"
              value={visitSearchQuery}
              onChange={(e) => setVisitSearchQuery(e.target.value)}
              placeholder="Search visits by patient name, ID, procedure, or address..."
              className="w-full min-h-[44px] pl-10 pr-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 font-medium placeholder:text-slate-400 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
            />
          </div>

          {/* Visits List */}
          <div className="space-y-3">
            {isLoadingVisits && visits.length === 0 ? (
              <div className="space-y-3" aria-busy="true" aria-label="Loading visits">
                {[0, 1, 2].map((idx) => (
                  <div key={idx} className="p-4 rounded-xl border border-slate-200 bg-white space-y-3">
                    <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100">
                      <div className="flex items-center gap-2.5">
                        <div className="w-9 h-9 rounded-lg skeleton-shimmer" />
                        <div className="space-y-1.5">
                          <div className="h-3.5 w-36 skeleton-shimmer rounded" />
                          <div className="h-2.5 w-20 skeleton-shimmer rounded" />
                        </div>
                      </div>
                      <div className="h-5 w-24 skeleton-shimmer rounded-lg" />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div className="h-3 w-full skeleton-shimmer rounded" />
                      <div className="h-3 w-full skeleton-shimmer rounded" />
                    </div>
                    <div className="h-10 w-full skeleton-shimmer rounded-xl" />
                  </div>
                ))}
              </div>
            ) : visits.length > 0 ? (
              visits.map((job) => {
                const statusLower = (job.status || '').toLowerCase();
                const stageSteps = [
                  { id: 'requested', label: 'Request', num: 1 },
                  { id: 'accepted', label: 'Accepted', num: 2 },
                  { id: 'enroute', label: 'En Route', num: 3 },
                  { id: 'arrived', label: 'Arrived', num: 4 },
                  { id: 'in_progress', label: 'In Care', num: 5 },
                  { id: 'completed', label: 'Done', num: 6 },
                ];

                const currentStepNum =
                  statusLower === 'requested' || statusLower === 'confirmed'
                    ? 1
                    : statusLower === 'accepted' || statusLower === 'assigned'
                    ? 2
                    : statusLower === 'enroute' || statusLower === 'en_route' || statusLower === 'on_the_way'
                    ? 3
                    : statusLower === 'arrived' || statusLower === 'arriving'
                    ? 4
                    : statusLower === 'in_progress' ||
                      statusLower === 'service_started' ||
                      statusLower === 'awaiting_completion_confirmation'
                    ? 5
                    : statusLower === 'completed'
                    ? 6
                    : 0;

                return (
                  <div
                    key={job.id}
                    onClick={() => handleOpenVisitDetail(job)}
                    className="p-3.5 sm:p-4 rounded-2xl border border-slate-200 bg-white hover:border-emerald-300 transition-all cursor-pointer flex flex-col space-y-3 shadow-2xs group"
                  >
                    {/* Header Row */}
                    <div className="flex items-start justify-between flex-wrap gap-2 border-b border-slate-100 pb-2.5">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-9 h-9 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-center shrink-0">
                          <ServiceIcon
                            category={job.category}
                            serviceName={job.serviceName}
                            className="w-4 h-4 text-emerald-700 shrink-0"
                          />
                        </div>
                        <div className="min-w-0">
                          <span className="font-extrabold text-xs sm:text-sm text-slate-900 group-hover:text-[#084d3e] block truncate">
                            {job.serviceName}
                          </span>
                          <span className="text-[10px] font-mono-num font-bold text-slate-500">#{job.id}</span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {statusLower === 'cancelled' ? (
                          getDispatchOutcomeBadge(job)
                        ) : (
                          <span
                            className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-lg border ${
                              statusLower === 'completed' ||
                              statusLower === 'in_progress' ||
                              statusLower === 'service_started' ||
                              statusLower === 'awaiting_completion_confirmation'
                                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                : statusLower === 'arrived' ||
                                  statusLower === 'arriving' ||
                                  statusLower === 'enroute' ||
                                  statusLower === 'en_route' ||
                                  statusLower === 'on_the_way'
                                ? 'bg-sky-50 text-sky-800 border-sky-200'
                                : statusLower === 'accepted' || statusLower === 'assigned'
                                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                : 'bg-amber-50 text-amber-800 border-amber-200'
                            }`}
                          >
                            {statusLower === 'confirmed' || statusLower === 'requested'
                              ? 'Awaiting'
                              : statusLower === 'accepted' || statusLower === 'assigned'
                              ? 'Accepted'
                              : statusLower === 'enroute' || statusLower === 'en_route' || statusLower === 'on_the_way'
                              ? 'En Route'
                              : statusLower === 'arrived' || statusLower === 'arriving'
                              ? 'Arrived'
                              : statusLower === 'in_progress' ||
                                statusLower === 'service_started' ||
                                statusLower === 'awaiting_completion_confirmation'
                              ? 'In Care'
                              : 'Completed'}
                          </span>
                        )}
                        <span className="text-xs sm:text-sm font-extrabold font-mono-num text-emerald-900">
                          ₹{job.totalAmount}
                        </span>
                      </div>
                    </div>

                    {/* Patient & Visit Metadata (2-Col Mobile Grid) */}
                    <div className="grid grid-cols-2 gap-2.5 text-xs text-slate-600">
                      <div className="min-w-0">
                        <p className="truncate font-bold text-slate-900">{job.patientName}</p>
                        <p className="text-[11px] text-slate-500 truncate mt-0.5">
                          <MapPin className="w-3 h-3 text-emerald-700 inline mr-1" />
                          {job.patientAddress}
                        </p>
                      </div>
                      <div className="min-w-0 text-right sm:text-left">
                        <p className="truncate">
                          <Calendar className="w-3.5 h-3.5 text-emerald-700 inline mr-1" />
                          <strong className="text-slate-900 font-mono-num">
                            {job.date} · {job.timeSlot}
                          </strong>
                        </p>
                        <div className="flex items-center justify-end sm:justify-start gap-2 flex-wrap mt-0.5">
                          {job.otpVerified && (
                            <span className="text-[10px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded inline-flex items-center gap-1">
                              <ShieldCheck className="w-3 h-3 text-emerald-700" /> OTP Verified
                            </span>
                          )}
                          {(job.prescriptionUrl || (job.prescriptions && job.prescriptions.length > 0)) && (
                            <span className="text-[10px] font-bold text-teal-800 bg-teal-50 border border-teal-200 px-1.5 py-0.5 rounded inline-flex items-center gap-1">
                              <FileCheck className="w-3 h-3 text-teal-700" /> Rx Attached
                            </span>
                          )}
                          {job.intakeIntent && (
                            <span className="text-[11px] text-emerald-800 font-medium truncate">
                              {job.intakeIntent}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {statusLower === 'cancelled' && (job.cancelReason || job.cancelledAt) && (
                      <div className="p-2.5 rounded-xl bg-rose-50/70 border border-rose-200 text-[11px] text-rose-900 flex items-center justify-between gap-2 flex-wrap">
                        <span className="flex items-center gap-1.5 font-semibold">
                          <XCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                          <span>{job.cancelReason || 'Visit cancelled'}</span>
                        </span>
                        {job.cancelledAt && (
                          <span className="text-[10px] font-mono-num text-rose-700">
                            {new Date(job.cancelledAt).toLocaleString()}
                          </span>
                        )}
                      </div>
                    )}

                    {(statusLower === 'in_progress' ||
                      statusLower === 'service_started' ||
                      statusLower === 'awaiting_completion_confirmation' ||
                      statusLower === 'completed') &&
                      job.serviceStartedAt && (
                        <div className="px-3 py-1.5 rounded-xl bg-teal-50 border border-teal-200 text-teal-900 text-xs font-bold flex items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5">
                            <Clock className="w-3.5 h-3.5 text-teal-700" />
                            <span>{statusLower === 'completed' ? 'Visit Duration' : 'Treatment Timer'}</span>
                          </span>
                          <span className="font-mono-num tracking-wider text-teal-950">
                            {formatDurationHms(
                              job.serviceStartedAt,
                              statusLower === 'completed'
                                ? (job.serviceEndedAt || job.completedByProviderAt || job.completedByPatientAt)
                                : null
                            )}
                          </span>
                        </div>
                      )}

                    {job?.vitalsRecorded &&
                      (job.vitalsRecorded.bloodPressure ||
                        job.vitalsRecorded.pulseRate ||
                        job.vitalsRecorded.temperature ||
                        job.vitalsRecorded.spO2) && (
                        <div className="p-2.5 rounded-xl bg-emerald-50/60 border border-emerald-200 text-[11px] text-emerald-950 font-medium flex items-center gap-3 flex-wrap">
                          <span className="font-bold flex items-center gap-1">
                            <Activity className="w-3.5 h-3.5 text-emerald-700" /> Vitals:
                          </span>
                          {job.vitalsRecorded.bloodPressure && (
                            <span className="font-mono-num">
                              BP: <strong>{job.vitalsRecorded.bloodPressure}</strong>
                            </span>
                          )}
                          {job.vitalsRecorded.pulseRate && (
                            <span className="font-mono-num">
                              Pulse: <strong>{job.vitalsRecorded.pulseRate}</strong>
                            </span>
                          )}
                          {job.vitalsRecorded.spO2 && (
                            <span className="font-mono-num">
                              SpO2: <strong>{job.vitalsRecorded.spO2}</strong>
                            </span>
                          )}
                          {job.vitalsRecorded.temperature && (
                            <span className="font-mono-num">
                              Temp: <strong>{job.vitalsRecorded.temperature}</strong>
                            </span>
                          )}
                        </div>
                      )}

                    {/* PROGRESSIVE LIFECYCLE STEP TRACKER */}
                    {statusLower !== 'cancelled' && (
                      <div className="p-2.5 bg-[#f6f8f7] rounded-xl border border-slate-200/70 space-y-1.5">
                        <div className="flex items-center justify-between text-[10.5px] font-bold text-slate-600">
                          <span className="text-slate-800 truncate">
                            {(statusLower === 'confirmed' || statusLower === 'requested') &&
                              'Booking awaiting your approval'}
                            {(statusLower === 'accepted' || statusLower === 'assigned') &&
                              'Accepted · Ready to depart'}
                            {(statusLower === 'enroute' ||
                              statusLower === 'en_route' ||
                              statusLower === 'on_the_way') &&
                              'En route to patient address'}
                            {(statusLower === 'arrived' || statusLower === 'arriving') &&
                              'Arrived at doorstep'}
                            {(statusLower === 'in_progress' ||
                              statusLower === 'service_started' ||
                              statusLower === 'awaiting_completion_confirmation') &&
                              'Treatment underway'}
                            {statusLower === 'completed' && 'Fulfilled & archived'}
                          </span>
                          <span className="font-mono-num text-[10px] text-slate-400 shrink-0 ml-2">
                            {currentStepNum}/6
                          </span>
                        </div>

                        <div className="grid grid-cols-6 gap-1 items-center">
                          {stageSteps.map((s) => {
                            const isPassed = currentStepNum > s.num;
                            const isCurrent = currentStepNum === s.num;
                            return (
                              <div key={s.id} className="flex flex-col items-center gap-0.5">
                                <div
                                  className={`w-full h-1.5 rounded-full transition-all ${
                                    isPassed ? 'bg-emerald-500' : isCurrent ? 'bg-[#084d3e]' : 'bg-slate-200'
                                  }`}
                                />
                                <span
                                  className={`text-[8.5px] truncate max-w-full font-bold ${
                                    isCurrent
                                      ? 'text-[#084d3e] font-extrabold'
                                      : isPassed
                                      ? 'text-emerald-700'
                                      : 'text-slate-400'
                                  }`}
                                >
                                  {s.label}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* ACTION ROW */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2 border-t border-slate-100">
                      <span className="text-[11px] text-emerald-800 font-semibold">
                        Tap card for full visit log &amp; vitals →
                      </span>

                      <div className="flex items-center gap-2 self-end sm:self-auto flex-wrap">
                        {(statusLower === 'confirmed' || statusLower === 'requested') && (
                          <>
                            <button
                              type="button"
                              onClick={async (e) => {
                                e.stopPropagation();
                                await handleUpdateStatus(job.id, 'cancelled');
                              }}
                              className="min-h-[40px] px-3.5 py-2 bg-rose-50/80 border border-rose-300 hover:bg-rose-100 text-rose-700 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1"
                            >
                              <X className="w-3.5 h-3.5" />
                              <span>Decline</span>
                            </button>
                            <button
                              type="button"
                              onClick={async (e) => {
                                e.stopPropagation();
                                await handleUpdateStatus(job.id, 'accepted');
                              }}
                              className="min-h-[40px] px-4 py-2 bg-[#084d3e] hover:bg-[#063f33] text-white rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>Accept</span>
                            </button>
                          </>
                        )}

                        {(statusLower === 'accepted' || statusLower === 'assigned') && (
                          <button
                            type="button"
                            onClick={async (e) => {
                              e.stopPropagation();
                              await startActiveBookingJourney(job.id);
                              await loadVisits(true);
                            }}
                            className="min-h-[40px] px-4 py-2 bg-[#084d3e] hover:bg-[#063f33] text-white rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5"
                          >
                            <Truck className="w-3.5 h-3.5" />
                            <span>Start Travel</span>
                          </button>
                        )}

                        {(statusLower === 'enroute' || statusLower === 'en_route' || statusLower === 'on_the_way') && (
                          <button
                            type="button"
                            onClick={async (e) => {
                              e.stopPropagation();
                              await markActiveBookingArrived(job.id);
                              await loadVisits(true);
                            }}
                            className="min-h-[40px] px-4 py-2 bg-[#084d3e] hover:bg-[#063f33] text-white rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5"
                          >
                            <MapPin className="w-3.5 h-3.5" />
                            <span>Arrived at Doorstep</span>
                          </button>
                        )}

                        {(statusLower === 'arrived' || statusLower === 'arriving') && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setOtpModalBooking(job);
                              setEnteredOtp('');
                              setOtpError('');
                            }}
                            className="min-h-[40px] px-4 py-2 bg-[#084d3e] hover:bg-[#063f33] text-white rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5"
                          >
                            <KeyRound className="w-3.5 h-3.5" />
                            <span>Verify Patient OTP</span>
                          </button>
                        )}

                        {(statusLower === 'in_progress' ||
                          statusLower === 'service_started' ||
                          statusLower === 'awaiting_completion_confirmation') &&
                          (job.isCompletedByProvider ? (
                            <div className="flex items-center gap-2">
                              <span className="px-3 py-1.5 bg-amber-50 text-amber-900 border border-amber-200 rounded-xl text-[11px] font-bold flex items-center gap-1">
                                <Clock className="w-3.5 h-3.5 text-amber-700" />
                                <span>Awaiting Patient</span>
                              </span>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleOpenVisitDetail(job);
                                }}
                                className="min-h-[38px] px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold cursor-pointer"
                              >
                                Chart
                              </button>
                            </div>
                          ) : (
                            <div className="flex flex-wrap items-center gap-2">
                              {job.isCompletedByPatient && (
                                <span className="px-2.5 py-1.5 bg-emerald-50 text-emerald-800 border border-emerald-200 rounded-xl text-[11px] font-bold flex items-center gap-1">
                                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
                                  <span>Patient Confirmed</span>
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleOpenVisitDetail(job);
                                }}
                                className="min-h-[40px] px-3.5 py-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 border border-emerald-200 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1"
                              >
                                <Activity className="w-3.5 h-3.5 text-emerald-700" />
                                <span>Vitals</span>
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setCheckoutOtpModalBooking(job);
                                  setEnteredCheckoutOtp('');
                                  setCheckoutOtpError('');
                                }}
                                className="min-h-[40px] px-4 py-2 bg-[#084d3e] hover:bg-[#063f33] text-white rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>Complete Visit</span>
                              </button>
                            </div>
                          ))}

                        {statusLower === 'completed' && (
                          <span className="px-2.5 py-1 bg-emerald-100 text-emerald-800 border border-emerald-200 rounded-lg text-[10.5px] font-bold flex items-center gap-1">
                            <CheckCircle2 className="w-3.5 h-3.5" /> Fulfilled
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })
            ) : (
              <div className="p-6 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-xl bg-slate-50/50 space-y-1.5">
                <CheckCircle2 className="w-6 h-6 text-emerald-600 mx-auto" />
                <p className="font-bold text-slate-800">
                  No {visitFilterTab === 'active' ? 'Active' : visitFilterTab === 'completed' ? 'Completed' : 'Cancelled'}{' '}
                  Visits Found
                </p>
                <p className="text-[11px]">
                  {visitSearchQuery.trim()
                    ? 'No MySQL visit records matched your search query.'
                    : 'Your MySQL visit queue for this tab is currently empty.'}
                </p>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* DETAIL MODAL */}
      {selectedBookingForDetail && (
        <VisitDetailsModal
          booking={selectedBookingForDetail}
          onClose={() => setSelectedBookingForDetail(null)}
          onSaveVitals={(bId, vitals) => handleSaveVitalsFromModal(bId, vitals)}
          onUpdateStatus={(bId, status) => handleUpdateStatus(bId, status)}
          isProviderView={true}
        />
      )}

      {/* OTP VERIFICATION MODAL TO UNLOCK BEDSIDE TREATMENT */}
      {otpModalBooking && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-150">
          <div className="bg-white rounded-3xl max-w-sm w-full shadow-2xl border border-slate-200 overflow-hidden">
            <div className="p-4 px-5 bg-[#084d3e] text-white text-center">
              <h3 className="text-sm font-bold font-heading">Enter Patient Security OTP</h3>
              <p className="text-[11px] text-emerald-100 mt-0.5">Verify bedside arrival before starting treatment</p>
            </div>
            <div className="p-5 space-y-4">
              <div className="w-11 h-11 rounded-2xl bg-emerald-50 text-emerald-700 flex items-center justify-center mx-auto border border-emerald-200">
                <KeyRound className="w-5 h-5" />
              </div>
              <p className="text-xs text-slate-500 text-center">
                Ask patient <strong className="text-slate-800">{otpModalBooking.patientName}</strong> for their 4-digit
                code shown on screen to start treatment.
              </p>
              <div className="space-y-2">
                <input
                  type="text"
                  maxLength={4}
                  value={enteredOtp}
                  onChange={(e) => {
                    setEnteredOtp(e.target.value);
                    setOtpError('');
                  }}
                  placeholder="e.g. 8716"
                  className="w-full text-center font-mono-num text-2xl font-black tracking-widest py-3 bg-slate-50 border border-emerald-400 rounded-xl focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600"
                />
                {otpError && <p className="text-xs text-rose-600 font-bold text-center">{otpError}</p>}
              </div>
              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setOtpModalBooking(null);
                    setEnteredOtp('');
                    setOtpError('');
                  }}
                  className="min-h-[44px] py-2.5 rounded-xl border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    if (!enteredOtp.trim()) {
                      setOtpError('Please enter the 4-digit OTP.');
                      return;
                    }
                    const res = await verifyOtpAndStartService(enteredOtp, otpModalBooking.id);
                    if (res.success) {
                      setOtpModalBooking(null);
                      setEnteredOtp('');
                      setOtpError('');
                      await refreshData();
                      await loadVisits(true);
                    } else {
                      setOtpError(res.error || 'Invalid OTP code.');
                    }
                  }}
                  className="min-h-[44px] py-2.5 bg-[#084d3e] hover:bg-[#063f33] text-white font-bold rounded-xl text-xs shadow-md cursor-pointer"
                >
                  Verify &amp; Unlock
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {checkoutOtpModalBooking && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs"
          onClick={() => setCheckoutOtpModalBooking(null)}
        >
          <div
            className="bg-white rounded-2xl max-w-sm w-full border border-slate-200 shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bg-[#084d3e] text-white px-5 py-4 flex items-center justify-between">
              <div>
                <h4 className="font-bold text-sm">Check-Out OTP Verification</h4>
                <p className="text-[11px] text-emerald-100">Booking #{checkoutOtpModalBooking.id}</p>
              </div>
              <button
                type="button"
                onClick={() => setCheckoutOtpModalBooking(null)}
                className="p-1.5 rounded-lg hover:bg-white/10 text-white cursor-pointer"
                aria-label="Close modal"
              >
                <XCircle className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <div className="w-11 h-11 rounded-2xl bg-emerald-50 text-emerald-700 flex items-center justify-center mx-auto border border-emerald-200">
                <KeyRound className="w-5 h-5" />
              </div>
              <p className="text-xs text-slate-500 text-center">
                Ask patient <strong className="text-slate-800">{checkoutOtpModalBooking.patientName}</strong> for their
                4-digit <strong>Check-Out OTP</strong> to verify completion and close the visit.
              </p>
              <div className="space-y-2">
                <input
                  type="text"
                  maxLength={4}
                  value={enteredCheckoutOtp}
                  onChange={(e) => {
                    setEnteredCheckoutOtp(e.target.value);
                    setCheckoutOtpError('');
                  }}
                  placeholder="e.g. 4921"
                  className="w-full text-center font-mono-num text-2xl font-black tracking-widest py-3 bg-slate-50 border border-emerald-400 rounded-xl focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600"
                />
                {checkoutOtpError && <p className="text-xs text-rose-600 font-bold text-center">{checkoutOtpError}</p>}
              </div>
              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setCheckoutOtpModalBooking(null);
                    setEnteredCheckoutOtp('');
                    setCheckoutOtpError('');
                  }}
                  className="min-h-[44px] py-2.5 rounded-xl border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    if (!enteredCheckoutOtp.trim()) {
                      setCheckoutOtpError('Please enter the 4-digit Check-Out OTP.');
                      return;
                    }
                    const res = await verifyCheckoutOtpAndComplete(enteredCheckoutOtp, checkoutOtpModalBooking.id);
                    if (res?.success) {
                      setCheckoutOtpModalBooking(null);
                      setEnteredCheckoutOtp('');
                      setCheckoutOtpError('');
                      await refreshData();
                      await loadVisits(true);
                    } else {
                      setCheckoutOtpError(res?.error || 'Invalid Check-Out OTP code.');
                    }
                  }}
                  className="min-h-[44px] py-2.5 bg-[#084d3e] hover:bg-[#063f33] text-white font-bold rounded-xl text-xs shadow-md cursor-pointer"
                >
                  Verify &amp; Close Visit
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {isLoadingDetail && selectedBookingForDetail && (
        <div className="sr-only" aria-live="polite">
          Loading latest visit record...
        </div>
      )}
    </div>
  );
};
