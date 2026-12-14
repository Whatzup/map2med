import React, { useMemo, useState } from 'react';
import { ApiError } from '../../api/client';
import { useCareX } from '../../context/CareXContext';
import { ServiceItem } from '../../types/carex';
import { MediaThumb } from '../flow/MedicalIllustrations';
import {
  AlertTriangle,
  ArrowLeft,
  Award,
  Camera,
  Check,
  ChevronDown,
  Edit3,
  Loader2,
  LogOut,
  Mail,
  MapPin,
  Phone,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Star,
  Stethoscope,
  Trash2,
  Upload,
  User,
  X,
  MessageSquarePlus,
} from 'lucide-react';
import { AppFeedbackModal } from '../modals/AppFeedbackModal';

const normalizeSkillText = (val?: string | null): string => String(val || '').trim().toLowerCase();

const doesBadgeMatchService = (badge: string, srv: ServiceItem): boolean => {
  const b = normalizeSkillText(badge);
  if (!b) return false;
  const candidates = [srv.name, srv.laymanTitle, srv.title].map(normalizeSkillText).filter(Boolean);
  return candidates.includes(b);
};

export const ProviderPortalView: React.FC = () => {
  const {
    providers,
    services,
    categories,
    activeProviderId,
    isLoggedIn,
    isAuthResolved,
    authenticatedRole,
    dbError,
    isLoadingDb,
    toggleProviderAvailability,
    updateProviderProfile,
    uploadProviderCredential,
    showToast,
    refreshData,
    openAuthModal,
    logout,
  } = useCareX();

  // Route / View Mode: 'profile' (Home Read-Only Profile) vs 'edit-profile' (Dedicated Edit Page)
  const [viewMode, setViewMode] = useState<'profile' | 'edit-profile'>('profile');

  // Collapsible boxes state
  const [isSkillsOpen, setIsSkillsOpen] = useState(true);
  const [isBoardAuditOpen, setIsBoardAuditOpen] = useState(true);

  // Skill Catalog Search & Category Filter (in Edit Profile mode)
  const [skillSearchQuery, setSkillSearchQuery] = useState('');
  const [skillCategoryFilter, setSkillCategoryFilter] = useState('all');

  // Modals & Uploads
  const [isUploadDocOpen, setIsUploadDocOpen] = useState(false);
  const [uploadDocType, setUploadDocType] = useState<
    'Medical License' | 'Government ID' | 'BLS / CPR Certification' | 'Malpractice Insurance'
  >('Medical License');
  const [uploadFileName, setUploadFileName] = useState('');

  // Logout Confirmation Modal
  const [isLogoutConfirmOpen, setIsLogoutConfirmOpen] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [isAppFeedbackOpen, setIsAppFeedbackOpen] = useState(false);

  const isProviderSession = Boolean(
    isLoggedIn && (authenticatedRole === 'provider' || authenticatedRole === 'admin')
  );

  // Current logged in provider from MySQL (strictly matched, never falls back to another clinician)
  const currentProvider = isProviderSession
    ? providers.find((p) => p.id === activeProviderId) || null
    : null;

  // Edit provider form state
  const [editName, setEditName] = useState(currentProvider?.name || '');
  const [editTitle, setEditTitle] = useState(currentProvider?.title || 'Registered Nurse (RN)');
  const [editBio, setEditBio] = useState(currentProvider?.bio || '');
  const [editPhone, setEditPhone] = useState(currentProvider?.phone || '');
  const [editEmail, setEditEmail] = useState(currentProvider?.email || '');
  const [editRate, setEditRate] = useState(currentProvider?.hourlyRate ? currentProvider.hourlyRate.toString() : '50');
  const [editLocation, setEditLocation] = useState(currentProvider?.currentLocationName || '');
  const [editAvatar, setEditAvatar] = useState(currentProvider?.avatar || '');

  const [isSavingProvider, setIsSavingProvider] = useState(false);
  const [isTogglingDuty, setIsTogglingDuty] = useState(false);
  const [togglingSkillId, setTogglingSkillId] = useState<string | null>(null);

  const skillCategoryOptions = useMemo(() => {
    if (categories && categories.length > 0) {
      return categories.map((c) => ({
        code: c.categoryCode,
        title: c.consumerGroupTitle || c.name || c.title || c.categoryCode,
        subTitle: c.subCategoryName || '',
      }));
    }
    const seen = new Map<string, { code: string; title: string; subTitle: string }>();
    for (const s of services) {
      const code = s.categoryCode || s.category;
      if (code && !seen.has(code)) {
        seen.set(code, {
          code,
          title: s.consumerGroupTitle || code.replace(/_/g, ' '),
          subTitle: s.subCategoryName || '',
        });
      }
    }
    return Array.from(seen.values());
  }, [categories, services]);

  React.useEffect(() => {
    if (currentProvider && viewMode !== 'edit-profile') {
      setEditName(currentProvider.name);
      setEditTitle(currentProvider.title);
      setEditBio(currentProvider.bio || '');
      setEditPhone(currentProvider.phone || '');
      setEditEmail(currentProvider.email || '');
      setEditRate(currentProvider.hourlyRate ? currentProvider.hourlyRate.toString() : '50');
      setEditLocation(currentProvider.currentLocationName || '');
      setEditAvatar(currentProvider.avatar || '');
    }
  }, [currentProvider, viewMode]);

  if (dbError) {
    return (
      <div className="min-h-screen bg-[#f6f8f7] text-slate-800 py-16 px-4 flex flex-col items-center justify-center text-center">
        <div className="p-6 rounded-2xl bg-white border border-rose-200 text-slate-900 max-w-md shadow-2xs space-y-4">
          <div className="w-12 h-12 rounded-xl bg-rose-50 border border-rose-200 text-rose-600 flex items-center justify-center mx-auto">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <h2 className="text-base font-extrabold font-heading text-slate-900">
            Database Connection Error / Service Unavailable
          </h2>
          <p className="text-xs text-slate-500 leading-relaxed">
            Unable to load practitioner profile and credential records from Hostinger MySQL.
          </p>
          <button
            type="button"
            onClick={() => refreshData()}
            className="w-full min-h-[44px] py-2.5 px-4 bg-[#084d3e] hover:bg-[#063f33] text-white font-bold rounded-xl text-xs shadow-2xs transition-all cursor-pointer flex items-center justify-center gap-2 active:scale-[0.98]"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Retry Database Connection</span>
          </button>
        </div>
      </div>
    );
  }

  if (!currentProvider) {
    if (!isAuthResolved || (isProviderSession && isLoadingDb)) {
      return (
        <div
          className="min-h-screen bg-[#f6f8f7] text-slate-800 py-4 px-3.5 sm:px-6 lg:px-8"
          aria-busy="true"
          aria-label="Loading clinician profile"
        >
          <div className="max-w-5xl mx-auto space-y-3.5">
            <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-2xs space-y-4">
              <div className="flex items-start gap-4">
                <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl skeleton-shimmer shrink-0" />
                <div className="flex-1 space-y-2.5">
                  <div className="h-5 w-48 skeleton-shimmer rounded" />
                  <div className="h-3.5 w-64 skeleton-shimmer rounded" />
                  <div className="h-16 w-full skeleton-shimmer rounded-xl" />
                </div>
              </div>
            </div>
            <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-2xs space-y-3">
              <div className="h-4 w-40 skeleton-shimmer rounded" />
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                {[0, 1, 2, 3].map((idx) => (
                  <div key={idx} className="h-12 skeleton-shimmer rounded-xl" />
                ))}
              </div>
            </div>
          </div>
        </div>
      );
    }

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
              ? 'You are currently signed in as a Patient. Please sign in with a Care Provider account to manage On-Duty status, skills, and credentials.'
              : 'Your clinician session is signed out or expired. Please log in to update On-Duty status, skills, and credentials.'}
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

  const activeBadges = currentProvider.badges || [];
  const providerDocuments = currentProvider.documents || [];

  const handleProviderAvatarChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      showToast('File Too Large', 'Please select an image smaller than 10MB.', 'warning');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') return;
      const rawDataUrl = reader.result;
      const img = new Image();
      img.onload = () => {
        try {
          const maxDim = 360;
          const scale = Math.min(1, maxDim / Math.max(img.width || maxDim, img.height || maxDim));
          const w = Math.max(1, Math.round((img.width || maxDim) * scale));
          const h = Math.max(1, Math.round((img.height || maxDim) * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(img, 0, 0, w, h);
            setEditAvatar(canvas.toDataURL('image/jpeg', 0.82));
          } else {
            setEditAvatar(rawDataUrl);
          }
        } catch {
          setEditAvatar(rawDataUrl);
        }
        showToast('Photo Ready', 'Click Save Changes to update your profile photo.', 'info');
      };
      img.onerror = () => {
        setEditAvatar(rawDataUrl);
        showToast('Photo Ready', 'Click Save Changes to update your profile photo.', 'info');
      };
      img.src = rawDataUrl;
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleSaveProfileForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSavingProvider) return;
    setIsSavingProvider(true);
    try {
      await updateProviderProfile(currentProvider.id, {
        name: editName,
        title: editTitle as any,
        bio: editBio,
        phone: editPhone,
        email: editEmail,
        hourlyRate: parseFloat(editRate) || 50,
        currentLocationName: editLocation,
        avatar: editAvatar,
      });
      setViewMode('profile');
      showToast('Profile Saved', 'Your practitioner profile and photo have been updated in MySQL.', 'success');
    } catch (err: any) {
      if (!(err instanceof ApiError && err.status === 401)) {
        showToast('Save Failed', err.message || 'Error saving profile changes.', 'error');
      }
    } finally {
      setIsSavingProvider(false);
    }
  };

  const handleToggleOnDuty = async () => {
    if (!currentProvider || isTogglingDuty) return;
    setIsTogglingDuty(true);
    try {
      await toggleProviderAvailability(currentProvider.id);
    } finally {
      setIsTogglingDuty(false);
    }
  };

  const handleToggleSkill = async (service: ServiceItem) => {
    if (!currentProvider || togglingSkillId) return;
    const isAlreadyAdded = activeBadges.some((b) => doesBadgeMatchService(b, service));
    const displayLabel = service.laymanTitle || service.name;
    const storedValue = service.name || displayLabel;

    const updatedBadges = isAlreadyAdded
      ? activeBadges.filter((b) => !doesBadgeMatchService(b, service))
      : Array.from(new Set([...activeBadges, storedValue]));

    setTogglingSkillId(service.id);
    try {
      await updateProviderProfile(currentProvider.id, {
        badges: updatedBadges,
      });
      if (isAlreadyAdded) {
        showToast('Skill Detached', `"${displayLabel}" removed from active profile capabilities.`, 'info');
      } else {
        showToast('Skill Added', `"${displayLabel}" attached to certified capabilities!`, 'success');
      }
    } catch (err) {
      console.warn('Error saving skills:', err);
    } finally {
      setTogglingSkillId(null);
    }
  };

  const handleConfirmLogout = async () => {
    setIsLoggingOut(true);
    try {
      await logout();
      setIsLogoutConfirmOpen(false);
      showToast('Logged Out', 'You have been safely signed out.', 'info');
    } finally {
      setIsLoggingOut(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#f6f8f7] text-slate-800 py-5 px-3.5 sm:px-6 lg:px-8 pb-28">
      <div className="max-w-5xl mx-auto space-y-4">
        {/* VIEW MODE 1: PROVIDER PROFILE & CREDENTIALS */}
        {viewMode === 'profile' && (
          <div className="space-y-4 animate-in fade-in duration-200">
            {/* Main Clinician Profile Header Card */}
            <div className="bg-white rounded-2xl border border-slate-200/80 p-4 sm:p-5 shadow-2xs space-y-4">
              <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
                <div className="flex items-start gap-3.5 min-w-0 flex-1">
                  <div className="relative shrink-0">
                    {currentProvider.avatar ? (
                      <MediaThumb
                        src={currentProvider.avatar}
                        alt={currentProvider.name}
                        className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl border-2 border-emerald-600 shadow-xs"
                      />
                    ) : (
                      <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl bg-gradient-to-br from-[#084d3e] to-[#047857] text-white font-extrabold text-xl flex items-center justify-center border-2 border-emerald-500 shadow-xs">
                        {currentProvider.name
                          ? currentProvider.name
                              .split(' ')
                              .map((n) => n[0])
                              .join('')
                              .substring(0, 2)
                              .toUpperCase()
                          : <User className="w-7 h-7" />}
                      </div>
                    )}
                    <span
                      className={`absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-full border-2 border-white ${
                        currentProvider.isAvailable ? 'bg-emerald-500' : 'bg-slate-400'
                      }`}
                      title={currentProvider.isAvailable ? 'Online Standby Active' : 'Offline'}
                    />
                  </div>

                  <div className="space-y-1.5 min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h1 className="text-base sm:text-lg font-extrabold text-slate-900 font-heading">
                        {currentProvider.name}
                      </h1>
                      <span className="px-2 py-0.5 rounded-lg text-[10px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200 whitespace-nowrap shrink-0">
                        {currentProvider.title}
                      </span>
                    </div>

                    <p className="text-xs text-slate-500 flex items-center gap-2 flex-wrap">
                      <span className="flex items-center gap-1 text-amber-600 font-bold font-mono-num">
                        <Star className="w-3.5 h-3.5 fill-amber-500 text-amber-500" />
                        {currentProvider.rating} ({currentProvider.reviewCount})
                      </span>
                      <span>•</span>
                      <span className="font-mono-num">{currentProvider.experienceYears} yrs exp</span>
                      <span>•</span>
                      <span className="font-mono-num font-bold text-slate-800">₹{currentProvider.hourlyRate}/hr</span>
                    </p>

                    <div className="flex items-center gap-3 text-[11px] text-slate-600 flex-wrap">
                      {currentProvider.phone && (
                        <span className="flex items-center gap-1 font-medium font-mono-num">
                          <Phone className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                          {currentProvider.phone}
                        </span>
                      )}
                      {currentProvider.email && (
                        <span className="flex items-center gap-1 font-medium truncate">
                          <Mail className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                          {currentProvider.email}
                        </span>
                      )}
                      <span className="flex items-center gap-1 font-medium">
                        <MapPin className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                        {currentProvider.currentLocationName}
                      </span>
                    </div>

                    <div className="p-3 rounded-xl bg-slate-50 border border-slate-100 space-y-1 mt-2">
                      <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                        Clinical Background &amp; Bio
                      </span>
                      <p className="text-xs text-slate-700 leading-relaxed font-medium">
                        {currentProvider.bio ||
                          'Board-certified practitioner specializing in acute medical care, wound management, vitals monitoring, and patient rehabilitation.'}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Primary Profile Actions */}
                <div className="grid grid-cols-2 md:grid-cols-1 gap-2 self-stretch md:self-start shrink-0">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(currentProvider.isAvailable)}
                    disabled={isTogglingDuty}
                    onClick={handleToggleOnDuty}
                    className={`flex items-center justify-between gap-3 px-3.5 py-2 rounded-xl border min-h-[44px] transition-all cursor-pointer disabled:opacity-70 ${
                      currentProvider.isAvailable
                        ? 'bg-emerald-50 border-emerald-300 text-emerald-900 shadow-2xs'
                        : 'bg-slate-50 border-slate-200 text-slate-700 hover:border-slate-300'
                    }`}
                  >
                    <span className="flex items-center gap-2 text-xs font-bold">
                      <span
                        className={`w-2 h-2 rounded-full transition-colors ${
                          currentProvider.isAvailable ? 'bg-emerald-500' : 'bg-slate-400'
                        }`}
                      />
                      <span>{currentProvider.isAvailable ? 'On-Duty' : 'Off-Duty'}</span>
                    </span>
                    <span
                      className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors shrink-0 ${
                        currentProvider.isAvailable ? 'bg-emerald-500' : 'bg-slate-300'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform shadow-2xs ${
                          currentProvider.isAvailable ? 'translate-x-6' : 'translate-x-1'
                        }`}
                      />
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setViewMode('edit-profile')}
                    className="min-h-[44px] py-2 px-4 bg-[#084d3e] hover:bg-[#063f33] text-white rounded-xl text-xs font-bold transition-all shadow-2xs flex items-center justify-center gap-1.5 cursor-pointer active:scale-[0.97]"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>Edit Profile</span>
                  </button>
                </div>
              </div>

              {/* 2-Column Mobile / 3-Column Desktop Operational Summary */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 sm:gap-3 text-xs">
                <div className="p-3 rounded-xl bg-[#f6f8f7] border border-slate-200/70 space-y-1">
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                    Coverage Zone
                  </span>
                  <p className="font-bold text-slate-900 truncate">{currentProvider.currentLocationName}</p>
                </div>
                <div className="p-3 rounded-xl bg-[#f6f8f7] border border-slate-200/70 space-y-1">
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                    Dispatch Radius
                  </span>
                  <p className="font-bold text-slate-900 font-mono-num">10 km Zone</p>
                </div>
                <div className="p-3 rounded-xl bg-[#f6f8f7] border border-slate-200/70 col-span-2 sm:col-span-1 space-y-1">
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                    Active Skills
                  </span>
                  <p className="font-bold text-emerald-800 font-mono-num">
                    {activeBadges.length} Certified Procedures
                  </p>
                </div>
              </div>
            </div>

            {/* CERTIFIED SKILLS & MEDICAL BOARD AUDIT */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
              {/* COLLAPSIBLE BOX 1: CERTIFIED SKILLS & CAPABILITIES */}
              <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs overflow-hidden transition-all">
                <div
                  onClick={() => setIsSkillsOpen(!isSkillsOpen)}
                  className="min-h-[56px] px-4 py-3.5 flex items-center justify-between cursor-pointer hover:bg-slate-50/80 transition-colors select-none"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center shrink-0">
                      <Award className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="text-xs sm:text-sm font-extrabold text-slate-900 truncate">
                        Certified Skills &amp; Capabilities
                      </h3>
                      <p className="text-[11px] text-slate-500 font-medium font-mono-num">
                        {activeBadges.length} active clinical procedures
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setViewMode('edit-profile');
                      }}
                      className="min-h-[38px] text-xs font-bold text-emerald-900 flex items-center gap-1 cursor-pointer bg-emerald-50 hover:bg-emerald-100 px-3 py-1.5 rounded-xl border border-emerald-200 shadow-2xs"
                    >
                      <Plus className="w-3.5 h-3.5 text-emerald-700" />
                      <span>Manage</span>
                    </button>
                    <div className="w-8 h-8 rounded-lg bg-slate-100 flex items-center justify-center text-slate-500 shrink-0">
                      <ChevronDown className={`w-4 h-4 transition-transform duration-200 ${isSkillsOpen ? 'rotate-180' : ''}`} />
                    </div>
                  </div>
                </div>

                {isSkillsOpen && (
                  <div className="px-4 pb-4 pt-3 border-t border-slate-100 space-y-2.5 animate-in fade-in duration-150">
                    <p className="text-[11px] text-slate-500 leading-relaxed">
                      Active clinical procedures certified for doorstep dispatches and patient skill matching.
                    </p>

                    {activeBadges.length > 0 ? (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {activeBadges.map((badge, idx) => {
                          const matchedSrv = services.find((s) => doesBadgeMatchService(badge, s));
                          const primaryLabel = matchedSrv?.laymanTitle || badge;
                          const secondaryLabel =
                            matchedSrv?.name &&
                            matchedSrv?.laymanTitle &&
                            matchedSrv.name.toLowerCase() !== matchedSrv.laymanTitle.toLowerCase()
                              ? matchedSrv.name
                              : matchedSrv?.consumerGroupTitle || '';

                          return (
                            <div
                              key={idx}
                              className="px-3 py-2.5 rounded-xl text-xs font-bold bg-emerald-50/60 text-emerald-950 border border-emerald-200 shadow-2xs flex items-center justify-between gap-2"
                            >
                              <div className="min-w-0">
                                <span className="block truncate">{primaryLabel}</span>
                                {secondaryLabel && (
                                  <span className="block text-[10px] font-medium text-emerald-800/80 truncate">
                                    {secondaryLabel}
                                  </span>
                                )}
                              </div>
                              <Check className="w-4 h-4 text-emerald-700 shrink-0" />
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="p-5 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-xl bg-slate-50/50 space-y-1.5">
                        <Award className="w-6 h-6 text-slate-300 mx-auto" />
                        <p className="font-bold text-slate-700">No Skills Attached Yet</p>
                        <p className="text-[11px]">Click "Manage" to attach procedures.</p>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* COLLAPSIBLE BOX 2: MEDICAL BOARD AUDIT & CREDENTIALS */}
              <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs overflow-hidden transition-all">
                <div
                  onClick={() => setIsBoardAuditOpen(!isBoardAuditOpen)}
                  className="min-h-[56px] px-4 py-3.5 flex items-center justify-between cursor-pointer hover:bg-slate-50/80 transition-colors select-none"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-xl bg-sky-50 border border-sky-200 text-sky-700 flex items-center justify-center shrink-0">
                      <ShieldCheck className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="text-xs sm:text-sm font-extrabold text-slate-900 truncate">
                        Medical Board Audit
                      </h3>
                      <p className="text-[11px] text-slate-500 font-medium">
                        Licenses, government ID &amp; certifications
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setIsUploadDocOpen(true);
                      }}
                      className="min-h-[38px] text-xs font-bold text-white flex items-center gap-1 cursor-pointer bg-[#084d3e] hover:bg-[#063f33] px-3 py-1.5 rounded-xl shadow-2xs"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>Upload</span>
                    </button>
                    <div className="w-8 h-8 rounded-lg bg-slate-100 flex items-center justify-center text-slate-500 shrink-0">
                      <ChevronDown
                        className={`w-4 h-4 transition-transform duration-200 ${isBoardAuditOpen ? 'rotate-180' : ''}`}
                      />
                    </div>
                  </div>
                </div>

                {isBoardAuditOpen && (
                  <div className="px-4 pb-4 pt-3 border-t border-slate-100 space-y-2.5 animate-in fade-in duration-150">
                    {providerDocuments.length > 0 ? (
                      providerDocuments.map((doc) => (
                        <div
                          key={doc.id}
                          className="p-3 rounded-xl bg-slate-50 border border-slate-100 flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="space-y-0.5 min-w-0">
                            <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                              {doc.docType}
                            </span>
                            <p className="font-bold text-slate-900 truncate">{doc.fileName}</p>
                            <p className="text-[10px] text-slate-400 font-mono-num">Uploaded {doc.uploadedAt}</p>
                          </div>
                          <span
                            className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-lg border shrink-0 ${
                              doc.status === 'verified'
                                ? 'text-emerald-800 bg-emerald-100 border-emerald-200'
                                : doc.status === 'rejected'
                                ? 'text-rose-800 bg-rose-100 border-rose-200'
                                : 'text-amber-800 bg-amber-100 border-amber-200'
                            }`}
                          >
                            {doc.status === 'verified' ? '✓ verified' : doc.status.replace(/_/g, ' ')}
                          </span>
                        </div>
                      ))
                    ) : (
                      <div className="p-5 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-xl bg-slate-50/50 space-y-1.5">
                        <ShieldCheck className="w-6 h-6 text-slate-300 mx-auto" />
                        <p className="font-bold text-slate-700">No Credentials Uploaded Yet</p>
                        <p className="text-[11px]">
                          Click "Upload" to submit your medical board license or certifications to MySQL.
                        </p>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* SEND APP FEEDBACK SECTION */}
            <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-teal-50 border border-teal-200 text-teal-800 flex items-center justify-center shrink-0">
                  <MessageSquarePlus className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-xs font-extrabold text-slate-900 uppercase tracking-wider">Send App Feedback</h3>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Share clinician app feedback on dispatch, navigation, or payouts.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsAppFeedbackOpen(true)}
                className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 rounded-xl bg-[#084d3e] hover:bg-[#063f33] text-white text-xs font-extrabold transition-all shadow-2xs flex items-center justify-center gap-2 cursor-pointer active:scale-[0.98]"
              >
                <MessageSquarePlus className="w-4 h-4" />
                <span>Send App Feedback</span>
              </button>
            </div>

            {/* DEDICATED LOGOUT SECTION */}
            <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-xs font-extrabold text-slate-900 uppercase tracking-wider">Account Session</h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Sign out of your Map2Medic Care Specialist session on this device.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsLogoutConfirmOpen(true)}
                className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 rounded-xl border border-rose-300 hover:border-rose-400 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-extrabold transition-all shadow-2xs flex items-center justify-center gap-2 cursor-pointer active:scale-[0.98]"
              >
                <LogOut className="w-4 h-4 text-rose-600" />
                <span>Logout</span>
              </button>
            </div>
          </div>
        )}

        {/* VIEW MODE 2: EDIT PROFILE & SKILLS CATALOG MANAGER */}
        {viewMode === 'edit-profile' && (
          <div className="space-y-4 animate-in fade-in duration-200">
            <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/80 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setViewMode('profile')}
                  className="min-h-[44px] py-2 px-3.5 rounded-xl border border-slate-200 hover:border-emerald-300 bg-slate-50 hover:bg-emerald-50 text-slate-700 hover:text-emerald-800 transition-all cursor-pointer flex items-center gap-1.5 text-xs font-bold shadow-2xs shrink-0"
                >
                  <ArrowLeft className="w-4 h-4 text-emerald-700" />
                  <span>Back</span>
                </button>

                <div>
                  <h1 className="text-base sm:text-lg font-extrabold font-heading text-slate-900">
                    Edit Profile &amp; Manage Skills
                  </h1>
                  <p className="text-[11px] text-slate-500">
                    Update personal details and certified clinical procedures.
                  </p>
                </div>
              </div>

              <span className="text-xs font-bold font-mono-num text-emerald-800 bg-emerald-50 px-3 py-1 rounded-lg border border-emerald-200 self-start sm:self-auto whitespace-nowrap">
                {activeBadges.length} Certified Skills
              </span>
            </div>

            {/* PERSONAL DETAILS FORM */}
            <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/80 shadow-2xs space-y-3.5">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-900 border-b border-slate-100 pb-2.5 flex items-center gap-2">
                <Edit3 className="w-4 h-4 text-emerald-700" />
                <span>Personal &amp; Contact Details</span>
              </h3>

              <form onSubmit={handleSaveProfileForm} className="space-y-4">
                {/* Photo Upload Section */}
                <div className="flex flex-wrap items-center justify-between gap-4 p-3.5 rounded-2xl bg-slate-50 border border-slate-200/80">
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-16 h-16 rounded-2xl overflow-hidden bg-white border border-slate-200 shrink-0 flex items-center justify-center shadow-2xs">
                      {editAvatar ? (
                        <img src={editAvatar} alt="Practitioner Preview" className="w-full h-full object-cover" />
                      ) : (
                        <User className="w-7 h-7 text-slate-400" />
                      )}
                    </div>
                    <div className="space-y-1.5 min-w-0">
                      <p className="text-xs font-bold text-slate-900">Profile Photo</p>
                      <div className="flex flex-wrap items-center gap-2">
                        <label className="min-h-[40px] px-3.5 py-2 rounded-xl bg-white hover:bg-emerald-50 border border-slate-300 hover:border-emerald-400 text-xs font-bold text-slate-800 inline-flex items-center gap-1.5 cursor-pointer transition-colors">
                          <Camera className="w-4 h-4 text-emerald-700" />
                          <span>Change Photo</span>
                          <input type="file" accept="image/*" onChange={handleProviderAvatarChange} className="hidden" />
                        </label>
                        {editAvatar && (
                          <button
                            type="button"
                            onClick={() => setEditAvatar('')}
                            className="min-h-[40px] px-3 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200 text-xs font-bold text-rose-700 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Remove</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 mb-1 uppercase tracking-wider">
                      Full Practitioner Name
                    </label>
                    <input
                      type="text"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      className="w-full min-h-[44px] bg-slate-50 border border-slate-200 rounded-xl py-2 px-3 text-xs text-slate-900 font-medium focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 mb-1 uppercase tracking-wider">
                      Clinical Title / Specialty
                    </label>
                    <select
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value as any)}
                      className="w-full min-h-[44px] bg-slate-50 border border-slate-200 rounded-xl py-2 px-3 text-xs text-slate-900 font-medium focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                    >
                      <option value="Registered Nurse (RN)">Registered Nurse (RN)</option>
                      <option value="General Physician (MD)">General Physician (MD)</option>
                      <option value="Licensed Physiotherapist">Licensed Physiotherapist</option>
                      <option value="Phlebotomist / Lab Tech">Phlebotomist / Lab Tech</option>
                      <option value="Pediatric Nurse">Pediatric Nurse</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 mb-1 uppercase tracking-wider">
                      Phone Number
                    </label>
                    <input
                      type="text"
                      value={editPhone}
                      onChange={(e) => setEditPhone(e.target.value)}
                      className="w-full min-h-[44px] bg-slate-50 border border-slate-200 rounded-xl py-2 px-3 text-xs text-slate-900 font-medium focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 mb-1 uppercase tracking-wider">
                      Email Address
                    </label>
                    <input
                      type="email"
                      value={editEmail}
                      onChange={(e) => setEditEmail(e.target.value)}
                      className="w-full min-h-[44px] bg-slate-50 border border-slate-200 rounded-xl py-2 px-3 text-xs text-slate-900 font-medium focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 mb-1 uppercase tracking-wider">
                      Location / Zone
                    </label>
                    <input
                      type="text"
                      value={editLocation}
                      onChange={(e) => setEditLocation(e.target.value)}
                      className="w-full min-h-[44px] bg-slate-50 border border-slate-200 rounded-xl py-2 px-3 text-xs text-slate-900 font-medium focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-500 mb-1 uppercase tracking-wider">
                    Clinical Background &amp; Bio
                  </label>
                  <textarea
                    rows={3}
                    value={editBio}
                    onChange={(e) => setEditBio(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl py-2 px-3 text-xs text-slate-900 font-medium focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 resize-none"
                  />
                </div>

                <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    disabled={isSavingProvider}
                    onClick={() => setViewMode('profile')}
                    className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer disabled:opacity-60"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSavingProvider}
                    className="min-h-[44px] px-5 py-2 rounded-xl bg-[#084d3e] hover:bg-[#063f33] text-white text-xs font-bold shadow-sm cursor-pointer active:scale-[0.98] inline-flex items-center gap-1.5 disabled:opacity-60"
                  >
                    {isSavingProvider ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Saving...</span>
                      </>
                    ) : (
                      <>
                        <Check className="w-3.5 h-3.5 stroke-[2.75]" />
                        <span>Save Changes</span>
                      </>
                    )}
                  </button>
                </div>
              </form>
            </div>

            {/* SKILLS & CAPABILITIES CATALOG MANAGEMENT */}
            <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/80 shadow-2xs space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
                <div>
                  <span className="text-[11px] font-bold text-emerald-800 uppercase tracking-wider">
                    Clinical Competency Catalog
                  </span>
                  <h3 className="text-base font-extrabold font-heading text-slate-900 mt-0.5">
                    Manage Certified Skills &amp; Capabilities
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Attach procedures you are certified to perform for skill-matched dispatch.
                  </p>
                </div>

                <div className="px-3.5 py-2 bg-[#f6f8f7] border border-slate-200 rounded-xl text-left sm:text-right shrink-0">
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                    Active Profile
                  </span>
                  <span className="text-sm font-extrabold text-emerald-900 font-mono-num">
                    {activeBadges.length} Procedures
                  </span>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                <div className="relative flex-1 w-full">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
                  <input
                    type="text"
                    value={skillSearchQuery}
                    onChange={(e) => setSkillSearchQuery(e.target.value)}
                    placeholder="Search clinical procedures..."
                    className="w-full min-h-[44px] pl-10 pr-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 font-medium placeholder:text-slate-400 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                  />
                </div>

                <select
                  value={skillCategoryFilter}
                  onChange={(e) => setSkillCategoryFilter(e.target.value)}
                  className="w-full sm:w-auto min-h-[44px] py-2 px-3 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 font-medium focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                >
                  <option value="all">All Categories ({services.length})</option>
                  {skillCategoryOptions.map((cat) => (
                    <option key={cat.code} value={cat.code}>
                      {cat.title}
                      {cat.subTitle ? ` — ${cat.subTitle}` : ''}
                    </option>
                  ))}
                </select>
              </div>

              {/* Strict 2-Column Mobile / 3-Column Desktop Skill Toggle Cards */}
              <div className="grid grid-cols-2 lg:grid-cols-3 gap-2.5 sm:gap-3">
                {services
                  .filter((srv) => {
                    const srvCatCode = srv.categoryCode || srv.category;
                    const matchCat = skillCategoryFilter === 'all' || srvCatCode === skillCategoryFilter;
                    const query = skillSearchQuery.toLowerCase().trim();
                    const matchQuery =
                      !query ||
                      srv.name.toLowerCase().includes(query) ||
                      (srv.laymanTitle && srv.laymanTitle.toLowerCase().includes(query)) ||
                      (srv.laymanSubtitle && srv.laymanSubtitle.toLowerCase().includes(query)) ||
                      (srv.consumerGroupTitle && srv.consumerGroupTitle.toLowerCase().includes(query)) ||
                      (srv.subCategoryName && srv.subCategoryName.toLowerCase().includes(query)) ||
                      (srv.searchSynonyms && srv.searchSynonyms.toLowerCase().includes(query)) ||
                      srv.description.toLowerCase().includes(query);
                    return matchCat && matchQuery;
                  })
                  .map((srv) => {
                    const isMapped = activeBadges.some((b) => doesBadgeMatchService(b, srv));
                    const displayTitle = srv.laymanTitle || srv.name;
                    const showClinicalName =
                      srv.name && srv.laymanTitle && srv.name.toLowerCase() !== srv.laymanTitle.toLowerCase();
                    const categoryLabel =
                      srv.consumerGroupTitle || srv.subCategoryName || srv.category.replace(/_/g, ' ');
                    const isBusy = togglingSkillId === srv.id;

                    return (
                      <div
                        key={srv.id}
                        className={`p-3 sm:p-4 rounded-2xl border transition-all flex flex-col justify-between space-y-3 shadow-2xs ${
                          isMapped ? 'bg-emerald-50/50 border-emerald-500' : 'bg-white border-slate-200 hover:border-emerald-300'
                        }`}
                      >
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="text-[9.5px] font-bold uppercase tracking-wider text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200 truncate">
                              {categoryLabel}
                            </span>
                            {isMapped && (
                              <Check className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                            )}
                          </div>

                          <h4 className="text-xs font-extrabold text-slate-900 line-clamp-2">{displayTitle}</h4>
                          {showClinicalName && (
                            <p className="text-[10.5px] font-semibold text-emerald-800 line-clamp-1">{srv.name}</p>
                          )}
                          <p className="text-[11px] text-slate-500 leading-snug line-clamp-2">
                            {srv.laymanSubtitle || srv.description}
                          </p>

                          <div className="text-[10.5px] text-slate-500 font-semibold pt-0.5 font-mono-num">
                            {srv.duration} · ₹{srv.price}
                          </div>
                        </div>

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleToggleSkill(srv)}
                          className={`w-full min-h-[40px] py-2 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer shadow-2xs active:scale-[0.97] disabled:opacity-60 ${
                            isMapped
                              ? 'bg-rose-50/80 hover:bg-rose-100 text-rose-700 border border-rose-300'
                              : 'bg-[#084d3e] hover:bg-[#063f33] text-white'
                          }`}
                        >
                          {isBusy ? (
                            <>
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              <span>Saving...</span>
                            </>
                          ) : isMapped ? (
                            <>
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Remove</span>
                            </>
                          ) : (
                            <>
                              <Plus className="w-3.5 h-3.5" />
                              <span>Add Skill</span>
                            </>
                          )}
                        </button>
                      </div>
                    );
                  })}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* UPLOAD CREDENTIAL DOCUMENT MODAL */}
      {isUploadDocOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white rounded-3xl shadow-2xl border border-slate-200 max-w-md w-full overflow-hidden">
            <div className="p-4 px-5 bg-[#084d3e] text-white relative">
              <button
                type="button"
                onClick={() => setIsUploadDocOpen(false)}
                className="absolute top-3.5 right-3.5 min-w-[36px] min-h-[36px] flex items-center justify-center text-emerald-200 hover:text-white rounded-xl hover:bg-white/10 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
              <h3 className="text-sm font-bold font-heading">Upload Practitioner Credential</h3>
              <p className="text-[11px] text-emerald-100 mt-0.5">
                Submit medical board licenses, certifications, or IDs for verification.
              </p>
            </div>

            <div className="p-4 sm:p-5 space-y-3">
              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-1 uppercase tracking-wider">
                  Credential Type
                </label>
                <select
                  value={uploadDocType}
                  onChange={(e) => setUploadDocType(e.target.value as any)}
                  className="w-full min-h-[44px] bg-slate-50 border border-slate-200 rounded-xl py-2 px-3 text-xs text-slate-900 font-medium focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                >
                  <option value="Medical License">Medical Board License</option>
                  <option value="BLS / CPR Certification">BLS / CPR Certification</option>
                  <option value="Government ID">Government Photo ID</option>
                  <option value="Malpractice Insurance">Malpractice Insurance</option>
                </select>
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-1 uppercase tracking-wider">
                  Document File Name
                </label>
                <input
                  type="text"
                  value={uploadFileName}
                  onChange={(e) => setUploadFileName(e.target.value)}
                  placeholder="e.g. State_Medical_Board_License.pdf"
                  className="w-full min-h-[44px] bg-slate-50 border border-slate-200 rounded-xl py-2 px-3 text-xs text-slate-900 font-medium focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsUploadDocOpen(false)}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    if (!uploadFileName.trim()) {
                      showToast('Name Required', 'Please enter a document file name.', 'warning');
                      return;
                    }
                    await uploadProviderCredential(currentProvider.id, uploadDocType, uploadFileName);
                    setIsUploadDocOpen(false);
                    setUploadFileName('');
                  }}
                  className="min-h-[44px] px-5 py-2 rounded-xl bg-[#084d3e] hover:bg-[#063f33] text-white text-xs font-bold shadow-sm cursor-pointer active:scale-[0.98]"
                >
                  Submit for Board Audit
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* LOGOUT CONFIRMATION MODAL */}
      {isLogoutConfirmOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white rounded-3xl shadow-2xl max-w-sm w-full border border-slate-200 p-6 text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-rose-100 text-rose-600 flex items-center justify-center mx-auto">
              <LogOut className="w-6 h-6 text-rose-600" />
            </div>

            <div>
              <h3 className="text-base font-extrabold text-slate-900">Log Out Confirmation</h3>
              <p className="text-xs text-slate-500 mt-1">
                Are you sure you want to sign out of your Map2Medic Care Specialist account? You will return to the login screen.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2.5 pt-2">
              <button
                type="button"
                disabled={isLoggingOut}
                onClick={() => setIsLogoutConfirmOpen(false)}
                className="min-h-[44px] py-2.5 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isLoggingOut}
                onClick={handleConfirmLogout}
                className="min-h-[44px] py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shadow-md cursor-pointer disabled:opacity-60"
              >
                {isLoggingOut ? 'Signing Out...' : 'Log Out'}
              </button>
            </div>
          </div>
        </div>
      )}
      <AppFeedbackModal
        isOpen={isAppFeedbackOpen}
        onClose={() => setIsAppFeedbackOpen(false)}
        userId={currentProvider.id}
        userRole="provider"
      />
    </div>
  );
};
