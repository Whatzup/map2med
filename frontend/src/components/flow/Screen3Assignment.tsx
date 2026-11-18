import React, { useState, useEffect, useRef, useCallback } from 'react';
import { 
  UserCheck, 
  ShieldCheck, 
  MapPin, 
  Clock, 
  Bell, 
  Check, 
  ArrowRight, 
  Star, 
  Zap, 
  Users, 
  AlertCircle, 
  RotateCcw, 
  Sparkles, 
  Timer,
  CheckCircle2,
  XCircle,
  Phone,
  Loader2
} from 'lucide-react';
import { HeaderBar } from './HeaderBar';
import { RadarScanner } from './RadarScanner';
import { MATCHING_CRITERIA } from '../../data/flowMockData';
import { useCareX } from '../../context/CareXContext';
import { HealthcareProvider } from '../../types/carex';

interface Screen3AssignmentProps {
  bookingId?: string;
  onSpecialistAssigned?: () => void;
  onAddressClick?: () => void;
  onCallSupportClick?: () => void;
  onTabChange?: (tab: 'home' | 'book' | 'orders' | 'profile') => void;
  deliveryAddress?: string;
}

interface RequestState {
  status: 'NONE' | 'PENDING' | 'ACCEPTED' | 'EXPIRED' | 'REJECTED' | 'NO_PROVIDER_AVAILABLE' | 'CANCELLED';
  remainingSeconds: number;
  requestId?: string;
  attemptNumber?: number;
  passNumber?: number;
  message?: string;
  providerId?: string;
  provider?: any;
}

export const Screen3Assignment: React.FC<Screen3AssignmentProps> = ({
  bookingId = '',
  onSpecialistAssigned,
  onAddressClick,
  onCallSupportClick,
  onTabChange,
  deliveryAddress
}) => {
  const { 
    activeBooking, 
    providers, 
    fetchEligibleProviders, 
    sendBookingRequestToProvider, 
    checkBookingRequestStatus, 
    switchToAutoAssign,
    retryBookingDispatch,
    cancelBooking,
    refreshData,
    showToast 
  } = useCareX();

  const currentBookingId = bookingId || activeBooking?.id || '';
  const currentMode = (activeBooking?.assignmentMode || 'AUTO').toUpperCase();

  // Local state for manual self-selection
  const [assignmentMode, setAssignmentMode] = useState<'AUTO' | 'MANUAL'>(currentMode as 'AUTO' | 'MANUAL');
  const [eligibleProviders, setEligibleProviders] = useState<any[]>([]);
  const [isLoadingProviders, setIsLoadingProviders] = useState(false);
  const [requestState, setRequestState] = useState<RequestState>({
    status: 'NONE',
    remainingSeconds: 0
  });
  const [selectedProviderId, setSelectedProviderId] = useState<string | null>(null);
  const [isSubmittingRequest, setIsSubmittingRequest] = useState(false);
  const [isRetryingDispatch, setIsRetryingDispatch] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const hasTransitionedRef = useRef(false);

  // Sync assignmentMode when activeBooking changes
  useEffect(() => {
    if (activeBooking?.assignmentMode) {
      setAssignmentMode(activeBooking.assignmentMode);
    }
  }, [activeBooking?.assignmentMode]);

  // Load eligible providers when in MANUAL mode (always live DB query with bookingId exclusion)
  const loadEligibleProviders = useCallback(async () => {
    setIsLoadingProviders(true);
    try {
      const serviceIds: string[] = [];
      if (activeBooking?.bookingItems && Array.isArray(activeBooking.bookingItems)) {
        activeBooking.bookingItems.forEach((item: any) => {
          if (item.serviceId) serviceIds.push(item.serviceId);
        });
      }
      if (serviceIds.length === 0 && activeBooking?.serviceId) {
        serviceIds.push(activeBooking.serviceId);
      }
      const data = await fetchEligibleProviders(serviceIds, undefined, undefined, currentBookingId || undefined);
      setEligibleProviders(Array.isArray(data) ? data : []);
    } catch (e) {
      console.warn('Failed to load eligible providers:', e);
      setEligibleProviders([]);
    } finally {
      setIsLoadingProviders(false);
    }
  }, [activeBooking, currentBookingId, fetchEligibleProviders]);

  useEffect(() => {
    if (assignmentMode === 'MANUAL') {
      loadEligibleProviders();
    }
  }, [assignmentMode, loadEligibleProviders]);

  // Polling for 20-second request lifecycle state
  const pollTimerRef = useRef<NodeJS.Timeout | null>(null);

  const pollRequestStatus = useCallback(async () => {
    if (!currentBookingId) return;
    const statusData = await checkBookingRequestStatus(currentBookingId);
    if (statusData && statusData.status) {
      setRequestState({
        status: statusData.status,
        remainingSeconds: statusData.remainingSeconds || 0,
        requestId: statusData.requestId,
        attemptNumber: statusData.attemptNumber,
        passNumber: statusData.passNumber,
        message: statusData.message,
        providerId: statusData.providerId,
        provider: statusData.provider
      });

      if (statusData.providerId && statusData.status === 'ACCEPTED') {
        setSelectedProviderId(statusData.providerId);
      }

      if (statusData.status === 'REJECTED' && assignmentMode === 'MANUAL') {
        loadEligibleProviders();
      }

      // If accepted, refresh state and auto-transition to Screen 4
      if (statusData.status === 'ACCEPTED' && !hasTransitionedRef.current) {
        hasTransitionedRef.current = true;
        if (pollTimerRef.current) clearInterval(pollTimerRef.current);
        await refreshData();
        showToast('Specialist Confirmed! 🎉', `${statusData.provider?.name || 'Care Specialist'} accepted your visit.`, 'success');
        setTimeout(() => {
          onSpecialistAssigned?.();
        }, 900);
      }
    }
  }, [currentBookingId, checkBookingRequestStatus, assignmentMode, loadEligibleProviders, refreshData, showToast, onSpecialistAssigned]);

  useEffect(() => {
    if (!currentBookingId) return;
    hasTransitionedRef.current = false;

    pollRequestStatus();
    pollTimerRef.current = setInterval(() => {
      pollRequestStatus();
    }, 1000);

    return () => {
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
      }
    };
  }, [currentBookingId, pollRequestStatus]);

  // Also trigger transition if activeBooking synced from Context polling reaches post-acceptance
  useEffect(() => {
    const s = (activeBooking?.status || '').toLowerCase();
    if (!hasTransitionedRef.current && ['accepted', 'assigned', 'enroute', 'en_route', 'on_the_way', 'arrived', 'in_progress'].includes(s)) {
      hasTransitionedRef.current = true;
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
      setTimeout(() => {
        onSpecialistAssigned?.();
      }, 600);
    }
  }, [activeBooking?.status, onSpecialistAssigned]);

  // Handle Send Request to Provider (20-second timer)
  const handleSendRequest = async (providerId: string) => {
    if (!currentBookingId) return;
    setIsSubmittingRequest(true);
    setSelectedProviderId(providerId);
    try {
      const res = await sendBookingRequestToProvider(currentBookingId, providerId);
      if (res && res.success) {
        setRequestState({
          status: 'PENDING',
          remainingSeconds: 20,
          requestId: res.requestId,
          message: res.message
        });
      } else {
        loadEligibleProviders();
      }
    } catch (err) {
      console.warn('Error sending request:', err);
    } finally {
      setIsSubmittingRequest(false);
    }
  };

  // Handle Switch to Auto-Assign (stays on Screen 3 polling until provider accepts!)
  const handleSwitchToAuto = async () => {
    if (!currentBookingId) return;
    setAssignmentMode('AUTO');
    setSelectedProviderId(null);
    setRequestState({ status: 'PENDING', remainingSeconds: 20, message: 'Finding and confirming your care provider...' });
    await switchToAutoAssign(currentBookingId);
    pollRequestStatus();
  };

  // Handle Retry Dispatch when all providers exhausted
  const handleRetryDispatch = async () => {
    if (!currentBookingId || isRetryingDispatch) return;
    setIsRetryingDispatch(true);
    try {
      const res = await retryBookingDispatch(currentBookingId);
      if (res?.status === 'NO_PROVIDER_AVAILABLE') {
        setRequestState({ status: 'NO_PROVIDER_AVAILABLE', remainingSeconds: 0, message: res.message });
      } else {
        setRequestState({ status: 'PENDING', remainingSeconds: 20, requestId: res?.requestId, message: res?.message });
      }
      pollRequestStatus();
    } finally {
      setIsRetryingDispatch(false);
    }
  };

  // Handle Cancel Visit from Assignment Screen
  const handleCancelFromAssignment = async () => {
    const targetId = activeBooking?.id || currentBookingId;
    if (!targetId || isCancelling) return;
    setIsCancelling(true);
    try {
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      await cancelBooking(targetId, 'Cancelled during specialist matching');
      onTabChange?.('home');
    } catch (err: any) {
      showToast('Cannot Cancel Visit', err?.message || 'Unable to cancel this visit.', 'error');
    } finally {
      setIsCancelling(false);
    }
  };

  const activeStatusLower = (activeBooking?.status || '').toLowerCase();
  const isAccepted = requestState.status === 'ACCEPTED' || ['accepted', 'assigned', 'enroute', 'en_route', 'on_the_way', 'arrived', 'in_progress'].includes(activeStatusLower);
  const isNoProviderAvailable = !isAccepted && (requestState.status === 'NO_PROVIDER_AVAILABLE' || activeStatusLower === 'no_provider_available');

  // Strict privacy: ONLY read accepted provider details AFTER acceptance!
  const confirmedProvider = isAccepted
    ? (requestState.provider || (activeBooking?.providerId ? providers.find(p => p.id === activeBooking.providerId) : undefined))
    : undefined;
  const confirmedName = isAccepted ? (confirmedProvider?.name || activeBooking?.providerName || 'Care Specialist') : 'Matching in Progress';
  const confirmedTitle = isAccepted ? (confirmedProvider?.title || activeBooking?.providerTitle || 'Registered Nurse (RN)') : 'Verified Dispatch';
  const confirmedAvatar = isAccepted ? (confirmedProvider?.avatar || activeBooking?.providerAvatar || '/assets/ui/hero_doctor_seamless.jpg') : '/assets/ui/hero_doctor_seamless.jpg';

  const steps = [
    { label: 'Confirmed', state: 'completed' },
    { label: isAccepted ? 'Accepted' : 'Matching', state: isAccepted ? 'completed' : 'current' },
    { label: 'On the way', state: isAccepted ? 'current' : 'upcoming' },
    { label: 'Arriving', state: 'upcoming' },
    { label: 'Service Started', state: 'upcoming' },
  ];

  const isPending = !isAccepted && !isNoProviderAvailable && requestState.status === 'PENDING';
  const isExpired = !isAccepted && !isNoProviderAvailable && requestState.status === 'EXPIRED';
  const isRejected = !isAccepted && !isNoProviderAvailable && requestState.status === 'REJECTED';
  const isFailed = isExpired || isRejected;

  return (
    <div className="flex-1 flex flex-col bg-[#f8faf9] text-slate-800 text-left">
      {/* Top Header */}
      <HeaderBar 
        currentAddress={deliveryAddress} 
        onAddressClick={onAddressClick} 
        onCallSupportClick={onCallSupportClick} 
      />

      {/* Scrollable Content */}
      <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-3.5 scrollbar-thin pb-36">
        
        {/* Booking Confirmed Hero Banner */}
        <div className="relative overflow-hidden rounded-2xl bg-gradient-to-r from-[#064e3b] via-[#065f46] to-[#047857] text-white p-4 shadow-lg border border-emerald-800">
          <div className="relative z-10 pr-24">
            <div className="w-8 h-8 rounded-full bg-white/20 backdrop-blur-xs flex items-center justify-center mb-2 border border-white/40">
              <Check className="w-5 h-5 text-emerald-200 stroke-[3]" />
            </div>

            <h2 className="text-base font-extrabold tracking-tight">
              {isAccepted
                ? 'Specialist Confirmed!'
                : isNoProviderAvailable
                ? 'All Nearby Providers Busy'
                : 'Booking Confirmed!'}
            </h2>
            <div className="flex items-center gap-2 mt-0.5 flex-wrap">
              <span className="text-[10px] font-mono text-emerald-200">ID #{currentBookingId}</span>
              <span className="inline-flex items-center gap-1 bg-emerald-500/30 text-emerald-100 text-[9px] font-bold px-1.5 py-0.5 rounded border border-emerald-400/40">
                <Check className="w-2.5 h-2.5 stroke-[3] text-emerald-200" />
                <span>Payment Received</span>
              </span>
              <span className="inline-flex items-center gap-1 bg-white/20 text-white text-[9px] font-black px-1.5 py-0.5 rounded uppercase tracking-wider">
                {assignmentMode === 'MANUAL' ? 'Self-Selection' : 'Auto-Assign'}
              </span>
            </div>

            <p className="text-[10px] text-emerald-100 font-medium leading-relaxed mt-1.5 opacity-90">
              {isAccepted
                ? `Confirmed: ${confirmedName} (${confirmedTitle}) has accepted your visit.`
                : isNoProviderAvailable
                ? 'All matched providers are currently busy or did not accept in time. Tap Retry Dispatch below.'
                : assignmentMode === 'MANUAL'
                ? 'Select an eligible verified specialist nearby and send a direct 20-second booking request.'
                : 'Finding and confirming your care provider... Identity unlocks once accepted.'}
            </p>
          </div>

          <div className="absolute right-3 bottom-2.5 pointer-events-none flex items-center justify-end">
            {isAccepted ? (
              <div className="relative w-24 h-24 rounded-2xl overflow-hidden border border-white/20 shadow-2xl bg-gradient-to-t from-emerald-950/70 via-transparent to-transparent backdrop-blur-xs">
                <img 
                  src={confirmedAvatar} 
                  alt={confirmedName} 
                  className="w-full h-full object-cover object-top select-none"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-[#064e3b]/85 via-transparent to-transparent pointer-events-none"></div>
              </div>
            ) : (
              <div className="w-20 h-20 rounded-2xl border border-emerald-400/30 bg-emerald-950/60 flex items-center justify-center shadow-inner">
                <ShieldCheck className="w-9 h-9 text-emerald-300 animate-pulse" />
              </div>
            )}
          </div>
        </div>

        {/* 5-Step Process Tracker */}
        <div className="bg-white rounded-xl p-3 border border-slate-200/80 shadow-2xs">
          <div className="flex items-center justify-between relative">
            <div className="absolute top-3 left-4 right-4 h-0.5 bg-slate-200 -z-0"></div>
            <div className="absolute top-3 left-4 w-1/4 h-0.5 bg-emerald-600 -z-0"></div>

            {steps.map((step, idx) => (
              <div key={step.label} className="flex flex-col items-center z-10">
                <div
                  className={`w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold transition-all ${
                    step.state === 'completed'
                      ? 'bg-emerald-600 text-white shadow-xs'
                      : step.state === 'current'
                      ? 'bg-emerald-100 text-emerald-800 border-2 border-emerald-600 ring-2 ring-emerald-400/30 animate-pulse'
                      : 'bg-white text-slate-400 border border-slate-300'
                  }`}
                >
                  {step.state === 'completed' ? (
                    <Check className="w-3.5 h-3.5 stroke-[3]" />
                  ) : (
                    <span>{idx + 1}</span>
                  )}
                </div>
                <span
                  className={`text-[8.5px] mt-1 text-center font-medium ${
                    step.state === 'current'
                      ? 'font-bold text-emerald-800'
                      : step.state === 'completed'
                      ? 'text-slate-700'
                      : 'text-slate-400'
                  }`}
                >
                  {step.label}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* ========================================================================= */}
        {/* MODE 1: MANUAL PATIENT SELF-SELECTION OF PROVIDER (WITH 15S COUNTDOWN)   */}
        {/* ========================================================================= */}
        {assignmentMode === 'MANUAL' && (
          <div className="space-y-3 animate-in fade-in duration-150">
            
            {/* Header row with switch to auto option */}
            <div className="flex items-center justify-between bg-white p-3 rounded-xl border border-slate-200/90 shadow-2xs">
              <div>
                <h3 className="text-xs font-black text-slate-900 flex items-center gap-1.5">
                  <Users className="w-4 h-4 text-emerald-700" />
                  <span>Choose Care Specialist</span>
                </h3>
                <p className="text-[10px] text-slate-500">
                  Sorted by Skill Match (100%) &amp; Distance
                </p>
              </div>

              <button
                type="button"
                onClick={handleSwitchToAuto}
                className="px-2.5 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 rounded-lg text-[10.5px] font-extrabold flex items-center gap-1 transition-all cursor-pointer shadow-2xs"
              >
                <Zap className="w-3.5 h-3.5 text-amber-500 fill-amber-500" />
                <span>Switch to Auto-Assign</span>
              </button>
            </div>

            {/* TIMEOUT / REJECTED PROMINENT ALERT BANNER */}
            {isFailed && (
              <div className="bg-rose-50 border-2 border-rose-300 rounded-xl p-3 shadow-xs space-y-2 animate-in zoom-in-95 duration-200">
                <div className="flex items-start gap-2.5">
                  <div className="w-7 h-7 rounded-full bg-rose-100 text-rose-700 flex items-center justify-center shrink-0 mt-0.5">
                    <AlertCircle className="w-4 h-4 text-rose-600 stroke-[2.5]" />
                  </div>
                  <div className="min-w-0">
                    <h4 className="text-xs font-black text-rose-950 leading-tight">
                      Provider Not Available — Request Not Accepted
                    </h4>
                    <p className="text-[10.5px] text-rose-800 mt-0.5 font-medium leading-snug">
                      {isRejected
                        ? 'The practitioner declined this request and will not be re-routed for this visit.'
                        : 'The care specialist did not accept the request within the 20-second response window.'}
                    </p>
                  </div>
                </div>

                <div className="pt-2 border-t border-rose-200/80 flex flex-wrap items-center gap-1.5">
                  <span className="text-[10px] font-bold text-rose-900 mr-1">Recovery Actions:</span>
                  
                  {/* Action 1: Send Again (ONLY if timed out, never if declined) */}
                  {selectedProviderId && !isRejected && (
                    <button
                      type="button"
                      onClick={() => handleSendRequest(selectedProviderId)}
                      className="px-2.5 py-1 bg-white hover:bg-rose-100/60 text-rose-800 border border-rose-300 rounded-lg text-[10px] font-extrabold flex items-center gap-1 cursor-pointer transition-colors"
                    >
                      <RotateCcw className="w-3 h-3 text-rose-600" />
                      <span>Send Again (20s)</span>
                    </button>
                  )}

                  {/* Action 2: Select Another Provider */}
                  <button
                    type="button"
                    onClick={() => {
                      setRequestState({ status: 'NONE', remainingSeconds: 0 });
                      setSelectedProviderId(null);
                      loadEligibleProviders();
                    }}
                    className="px-2.5 py-1 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded-lg text-[10px] font-extrabold flex items-center gap-1 cursor-pointer transition-colors"
                  >
                    <Users className="w-3 h-3 text-slate-600" />
                    <span>Select Another</span>
                  </button>

                  {/* Action 3: Auto-Assign Best Available */}
                  <button
                    type="button"
                    onClick={handleSwitchToAuto}
                    className="px-2.5 py-1 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg text-[10px] font-black flex items-center gap-1 cursor-pointer transition-colors shadow-2xs"
                  >
                    <Zap className="w-3 h-3 text-amber-300 fill-amber-300" />
                    <span>Auto-Assign Best</span>
                  </button>
                </div>
              </div>
            )}

            {/* ACCEPTED CELEBRATION BANNER (Unlocks verified identity) */}
            {isAccepted && (
              <div className="bg-emerald-50 border-2 border-emerald-400 rounded-xl p-3 shadow-xs space-y-1.5 animate-in zoom-in-95 duration-200">
                <div className="flex items-center gap-2">
                  <div className="w-6 h-6 rounded-full bg-emerald-600 text-white flex items-center justify-center">
                    <Check className="w-4 h-4 stroke-[3]" />
                  </div>
                  <h4 className="text-xs font-black text-emerald-950">
                    Request Accepted by {confirmedName}!
                  </h4>
                </div>
                <p className="text-[10.5px] text-emerald-800 font-medium">
                  {confirmedTitle} confirmed. Opening live transit tracking &amp; masked call bridge...
                </p>
              </div>
            )}

            {/* ACTIVE 20-SECOND COUNTDOWN PROGRESS BAR */}
            {isPending && (
              <div className="bg-amber-50/90 border-2 border-amber-300 rounded-xl p-3 shadow-xs space-y-2 animate-in fade-in duration-200">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Timer className="w-4 h-4 text-amber-700 animate-spin" />
                    <div>
                      <h4 className="text-xs font-black text-amber-950">
                        Waiting for Provider Confirmation
                      </h4>
                      <p className="text-[10px] text-amber-800 font-medium">
                        {requestState.message || 'Finding and confirming your care provider...'}
                      </p>
                    </div>
                  </div>

                  {/* Synchronized 20s Countdown badge */}
                  <div className="text-right">
                    <span className="font-mono text-base font-black text-amber-950 tracking-wider">
                      00:{String(requestState.remainingSeconds).padStart(2, '0')}
                    </span>
                    <span className="block text-[8.5px] font-bold text-amber-700 uppercase">
                      20s Window
                    </span>
                  </div>
                </div>

                {/* Visual Progress Bar (20s to 0s) */}
                <div className="w-full bg-amber-200/80 rounded-full h-2 overflow-hidden">
                  <div 
                    className="bg-amber-600 h-full transition-all duration-1000 ease-linear rounded-full"
                    style={{ width: `${Math.min(100, Math.max(0, (requestState.remainingSeconds / 20) * 100))}%` }}
                  />
                </div>
              </div>
            )}

            {/* PROVIDERS LIST */}
            <div className="space-y-2.5">
              {isLoadingProviders ? (
                <div className="p-8 text-center bg-white rounded-xl border border-slate-200">
                  <RadarScanner autoProgress={false} />
                  <p className="text-xs font-bold text-slate-600 mt-2">Querying database for 100% skill matches...</p>
                </div>
              ) : eligibleProviders.length === 0 ? (
                <div className="p-6 text-center bg-white rounded-xl border border-slate-200">
                  <p className="text-xs font-bold text-slate-700">No available specialists in this instant radius.</p>
                  <button
                    onClick={handleSwitchToAuto}
                    className="mt-3 px-3 py-1.5 bg-emerald-700 text-white rounded-lg text-xs font-bold"
                  >
                    Auto-Assign Next Nearest Specialist
                  </button>
                </div>
              ) : (
                eligibleProviders.map((prov, index) => {
                  const isThisSelected = selectedProviderId === prov.id;
                  const isThisPending = isThisSelected && isPending;
                  const isThisFailed = isThisSelected && isFailed;
                  const isThisAccepted = isThisSelected && isAccepted;
                  const isCardLocked = isPending && !isThisSelected;

                  return (
                    <div
                      key={prov.id}
                      className={`p-3.5 rounded-2xl border transition-all text-left bg-white ${
                        isThisPending
                          ? 'border-amber-500 ring-2 ring-amber-400/80 shadow-md bg-amber-50/20'
                          : isThisAccepted
                          ? 'border-emerald-600 ring-2 ring-emerald-500 shadow-md bg-emerald-50/30'
                          : isThisFailed
                          ? 'border-rose-400 ring-1 ring-rose-300 bg-rose-50/20 shadow-xs'
                          : 'border-slate-200/90 hover:border-emerald-500/80 shadow-2xs'
                      } ${isCardLocked ? 'opacity-50 pointer-events-none' : ''}`}
                    >
                      <div className="flex items-start gap-3">
                        {/* Avatar */}
                        <div className="relative shrink-0">
                          <img
                            src={prov.avatar || '/assets/ui/hero_doctor_seamless.jpg'}
                            alt={prov.name}
                            className="w-13 h-13 rounded-2xl object-cover border border-slate-200 shadow-xs"
                          />
                          <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-emerald-500 text-white text-[8px] font-black flex items-center justify-center border-2 border-white">
                            #{index + 1}
                          </span>
                        </div>

                        {/* Details */}
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-1 flex-wrap">
                            <h4 className="text-xs font-black text-slate-900 truncate">
                              {prov.name}
                            </h4>
                            <span className="text-[9.5px] font-extrabold text-amber-500 flex items-center gap-0.5">
                              <Star className="w-3 h-3 fill-amber-400 text-amber-400" />
                              <span>{prov.rating || 4.9}</span>
                              <span className="text-slate-400 font-medium">({prov.reviewCount || 142})</span>
                            </span>
                          </div>

                          <p className="text-[10.5px] text-slate-600 font-semibold truncate mt-0.5">
                            {prov.title || 'Senior Registered Nurse (RN)'}
                          </p>

                          {/* Distance & ETA Badge */}
                          <div className="flex items-center gap-2 mt-1 flex-wrap text-[10px]">
                            <span className="inline-flex items-center gap-1 font-extrabold text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                              <MapPin className="w-3 h-3 text-emerald-700" />
                              <span>{prov.distanceKm || '1.2'} km away</span>
                            </span>
                            <span className="inline-flex items-center gap-1 font-bold text-teal-800 bg-teal-50 px-2 py-0.5 rounded border border-teal-200">
                              <Clock className="w-3 h-3 text-teal-700" />
                              <span>ETA ~{prov.etaMinutes || '8'} mins</span>
                            </span>
                            <span className="text-[10px] text-slate-500 font-medium">
                              {prov.experienceYears || 5}+ yrs exp
                            </span>
                          </div>

                          {/* Matched Skills Tags */}
                          {prov.matchedSkills && prov.matchedSkills.length > 0 && (
                            <div className="flex items-center gap-1 mt-2 flex-wrap">
                              <span className="text-[8.5px] font-bold text-slate-400 uppercase tracking-wider">
                                Skills:
                              </span>
                              {prov.matchedSkills.slice(0, 3).map((skill: string, sIdx: number) => (
                                <span
                                  key={sIdx}
                                  className="text-[9px] font-bold text-slate-700 bg-slate-100 px-1.5 py-0.5 rounded border border-slate-200"
                                >
                                  {skill.replace('Basic / Advanced ', '')}
                                </span>
                              ))}
                              <span className="text-[8.5px] font-extrabold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-200">
                                100% Match
                              </span>
                            </div>
                          )}

                          {/* Action Button */}
                          <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between gap-2">
                            <span className="text-xs font-black text-slate-900 font-mono">
                              ₹{prov.hourlyRate || 80}/hr
                            </span>

                            {isThisPending ? (
                              <div className="flex items-center gap-1.5 text-xs font-black text-amber-700 bg-amber-100/80 px-3 py-1.5 rounded-xl border border-amber-300">
                                <Timer className="w-3.5 h-3.5 animate-spin text-amber-700" />
                                <span>Awaiting Response (00:{String(requestState.remainingSeconds).padStart(2, '0')})</span>
                              </div>
                            ) : isThisAccepted ? (
                              <div className="flex items-center gap-1 text-xs font-black text-emerald-700 bg-emerald-100 px-3 py-1.5 rounded-xl border border-emerald-300">
                                <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                                <span>Accepted &amp; En Route</span>
                              </div>
                              ) : isThisFailed ? (
                              <div className="flex items-center gap-1.5">
                                <span className="text-[10px] font-bold text-rose-700">Request Not Accepted</span>
                                {!isRejected && (
                                  <button
                                    type="button"
                                    onClick={() => handleSendRequest(prov.id)}
                                    className="px-3 py-1.5 bg-rose-700 hover:bg-rose-800 text-white rounded-xl text-xs font-extrabold flex items-center gap-1 transition-all cursor-pointer shadow-2xs"
                                  >
                                    <RotateCcw className="w-3 h-3" />
                                    <span>Retry 20s</span>
                                  </button>
                                )}
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={isPending || isSubmittingRequest}
                                onClick={() => handleSendRequest(prov.id)}
                                className="px-3.5 py-1.5 bg-[#084d3e] hover:bg-[#063f33] active:scale-[0.98] text-white rounded-xl text-xs font-black flex items-center gap-1.5 transition-all cursor-pointer shadow-2xs disabled:opacity-50"
                              >
                                <span>Select &amp; Send Request</span>
                                <ArrowRight className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Bottom Fallback switch button */}
            <div className="p-3 bg-white rounded-xl border border-slate-200 text-center space-y-1.5">
              <p className="text-[10.5px] text-slate-500 font-medium">
                Want fastest instant dispatch without waiting?
              </p>
              <button
                type="button"
                onClick={handleSwitchToAuto}
                className="w-full py-2.5 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 font-extrabold text-xs rounded-xl flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                <Zap className="w-3.5 h-3.5 text-amber-500 fill-amber-500" />
                <span>Auto-Assign Best Available Specialist</span>
              </button>
            </div>
          </div>
        )}

        {/* ========================================================================= */}
        {/* MODE 2: AUTO-ASSIGNMENT (STRICT PRIVACY + 20S DIFFERENTIATED DISPATCH)     */}
        {/* ========================================================================= */}
        {assignmentMode === 'AUTO' && (
          <div className="space-y-3.5 animate-in fade-in duration-150">
            {/* Accepted Banner (Only unlocked after provider actually accepts!) */}
            {isAccepted ? (
              <div className="bg-emerald-50 border-2 border-emerald-400 rounded-2xl p-4 shadow-sm space-y-3 animate-in zoom-in-95 duration-200">
                <div className="flex items-center gap-3">
                  <img
                    src={confirmedAvatar}
                    alt={confirmedName}
                    className="w-12 h-12 rounded-2xl object-cover border border-emerald-300 shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <span className="text-[9.5px] font-black uppercase text-emerald-700 tracking-wider block">
                      Care Specialist Confirmed ✓
                    </span>
                    <h4 className="text-sm font-black text-emerald-950 truncate">{confirmedName}</h4>
                    <p className="text-[11px] text-emerald-800 font-semibold truncate">{confirmedTitle}</p>
                  </div>
                </div>
                <button
                  onClick={onSpecialistAssigned}
                  className="w-full bg-[#084d3e] hover:bg-[#064034] text-white py-3 px-4 rounded-xl font-bold text-xs shadow-md transition-all flex items-center justify-center gap-2 cursor-pointer"
                >
                  <span>Open Live Tracking &amp; OTP</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            ) : isNoProviderAvailable ? (
              /* Exhausted Dispatch Pool State */
              <div className="bg-amber-50 border-2 border-amber-300 rounded-2xl p-4 shadow-sm space-y-3 animate-in zoom-in-95 duration-200">
                <div className="flex items-start gap-2.5">
                  <div className="w-8 h-8 rounded-full bg-amber-100 text-amber-800 flex items-center justify-center shrink-0">
                    <AlertCircle className="w-5 h-5 text-amber-700" />
                  </div>
                  <div>
                    <h4 className="text-xs font-black text-amber-950">
                      No Providers Currently Available
                    </h4>
                    <p className="text-[10.5px] text-amber-900 mt-0.5 leading-relaxed font-medium">
                      All nearby verified specialists are busy or did not respond in time. Retry dispatch to ping clinicians again.
                    </p>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={isRetryingDispatch}
                    onClick={handleRetryDispatch}
                    className="py-2.5 px-3 bg-[#084d3e] hover:bg-[#063f33] disabled:opacity-60 text-white rounded-xl text-xs font-extrabold flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
                  >
                    {isRetryingDispatch ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <RotateCcw className="w-3.5 h-3.5" />
                    )}
                    <span>Retry Dispatch</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAssignmentMode('MANUAL');
                      loadEligibleProviders();
                    }}
                    className="py-2.5 px-3 bg-white hover:bg-slate-100 text-slate-800 border border-slate-300 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Users className="w-3.5 h-3.5 text-emerald-700" />
                    <span>Browse Free List</span>
                  </button>
                </div>
              </div>
            ) : (
              /* Privacy-Safe Radar & 20s Dispatch Countdown Card */
              <div className="bg-white rounded-xl p-4 border border-slate-200/80 shadow-2xs flex flex-col items-center text-center space-y-2.5">
                <div className="w-full flex items-center justify-between text-left bg-emerald-50/80 border border-emerald-200/80 rounded-xl px-3 py-2">
                  <div className="flex items-center gap-2">
                    <Timer className="w-4 h-4 text-emerald-700 animate-spin" />
                    <div>
                      <h4 className="text-xs font-black text-slate-900">
                        Finding &amp; confirming your care provider...
                      </h4>
                      <p className="text-[10px] text-slate-600 font-medium">
                        {requestState.passNumber === 2
                          ? 'Second-pass check on nearby specialists (Attempt #2)'
                          : requestState.attemptNumber
                          ? `Dispatch attempt #${requestState.attemptNumber} • Awaiting clinician acceptance`
                          : 'Matching nearest 100% skill-verified specialist'}
                      </p>
                    </div>
                  </div>
                  {requestState.remainingSeconds > 0 && (
                    <span className="font-mono text-xs font-black text-emerald-900 bg-white px-2 py-1 rounded-lg border border-emerald-200 shrink-0">
                      00:{String(requestState.remainingSeconds).padStart(2, '0')}
                    </span>
                  )}
                </div>

                {requestState.remainingSeconds > 0 && (
                  <div className="w-full bg-slate-100 rounded-full h-1.5 overflow-hidden">
                    <div
                      className="bg-emerald-600 h-full transition-all duration-1000 ease-linear rounded-full"
                      style={{ width: `${Math.min(100, Math.max(0, (requestState.remainingSeconds / 20) * 100))}%` }}
                    />
                  </div>
                )}

                <RadarScanner autoProgress={false} />

                <p className="text-[9.5px] text-slate-500 font-medium px-2">
                  Specialist profile, masked PSTN calling &amp; live map unlock automatically as soon as your clinician accepts.
                </p>

                {/* Option to switch to manual choice */}
                <button
                  type="button"
                  onClick={() => setAssignmentMode('MANUAL')}
                  className="mt-1 text-[10.5px] text-emerald-800 hover:text-emerald-950 font-bold underline flex items-center gap-1 cursor-pointer"
                >
                  <Users className="w-3 h-3 text-emerald-700" />
                  <span>Prefer to pick your own specialist? Browse Available List</span>
                </button>
              </div>
            )}

            {/* 4 Matching Criteria Grid (2x2) */}
            <div className="grid grid-cols-2 gap-2">
              {MATCHING_CRITERIA.map((crit) => {
                return (
                  <div
                    key={crit.id}
                    className="bg-white rounded-xl p-2.5 border border-slate-200/80 shadow-2xs flex items-start gap-2 text-left"
                  >
                    <div className="w-6 h-6 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-100 flex items-center justify-center shrink-0 mt-0.5">
                      {crit.id === 'skills' && <UserCheck className="w-3.5 h-3.5" />}
                      {crit.id === 'service' && <ShieldCheck className="w-3.5 h-3.5" />}
                      {crit.id === 'distance' && <MapPin className="w-3.5 h-3.5" />}
                      {crit.id === 'availability' && <Clock className="w-3.5 h-3.5" />}
                    </div>
                    <div>
                      <h5 className="text-[10px] font-bold text-slate-900 leading-tight">
                        {crit.title}
                      </h5>
                      <p className="text-[8.5px] text-slate-500 font-medium leading-tight mt-0.5">
                        {crit.desc}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Notification Alert Banner */}
            <div className="bg-emerald-50/70 border border-emerald-200/80 rounded-xl p-2.5 flex items-center gap-2.5 shadow-2xs">
              <div className="w-6 h-6 rounded-full bg-emerald-100 text-emerald-800 flex items-center justify-center shrink-0">
                <Bell className="w-3.5 h-3.5 text-emerald-700" />
              </div>
              <p className="text-[10px] text-emerald-950 font-medium">
                You will be notified immediately once your care specialist confirms.
              </p>
            </div>
          </div>
        )}

        {/* Cancel Visit Option */}
        <div className="pt-1">
          <button
            type="button"
            disabled={isCancelling}
            onClick={handleCancelFromAssignment}
            className="w-full py-2.5 px-4 rounded-xl bg-rose-50 hover:bg-rose-100 disabled:opacity-50 text-rose-700 border border-rose-200 text-xs font-extrabold flex items-center justify-center gap-1.5 transition-all cursor-pointer"
          >
            {isCancelling ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Cancelling Visit...</span>
              </>
            ) : (
              <>
                <XCircle className="w-3.5 h-3.5" />
                <span>Cancel Visit</span>
              </>
            )}
          </button>
        </div>

      </div>
    </div>
  );
};
