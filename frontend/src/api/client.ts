import type {
  AppFeedback,
  AppNotification,
  Booking,
  CareDurationPlan,
  FamilyMemberProfile,
  HealthcareProvider,
  PatientPrescriptionRecord,
  PatientUser,
  PatientVitalRecord,
  SavedAddress,
  ServiceCategoryGroup,
  ServiceItem,
  UserRole,
  VisitReview,
} from '../types/carex';
import type {
  AdminAuditLogItem,
  AdminAuthResponse,
  AdminBookingItem,
  AdminBookingTimelineResponse,
  AdminBootstrapStatus,
  AdminCatalogCategory,
  AdminCatalogItem,
  AdminOverviewMetrics,
  AdminPagination,
  AdminPrincipal,
  AdminProviderItem,
  AdminRole,
  AdminUserItem,
} from '../types/admin';

const rawBase = (import.meta.env.VITE_API_BASE_URL || '/api').replace(/\/+$/, '');
export const API_ROOT = rawBase.endsWith('/v1') ? rawBase.slice(0, -3) : rawBase;

export class ApiError extends Error {
  status: number;
  data: any;

  constructor(message: string, status: number, data?: any) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

export function isServiceUnavailableError(err: unknown): boolean {
  if (err instanceof ApiError) {
    return err.status === 503;
  }
  return true;
}

let inMemoryAuthToken: string | null = null;

export function setAuthToken(token: string | null): void {
  inMemoryAuthToken = token && token.trim() ? token.trim() : null;
}

export function getAuthToken(): string | null {
  return inMemoryAuthToken;
}

async function requestJson<T>(
  path: string,
  options?: RequestInit & { noCache?: boolean }
): Promise<T> {
  const { noCache, headers, ...rest } = options || {};
  let url = `${API_ROOT}${path}`;
  if (noCache) {
    const sep = url.includes('?') ? '&' : '?';
    url = `${url}${sep}_t=${Date.now()}`;
  }

  const isFormData = typeof FormData !== 'undefined' && rest.body instanceof FormData;
  const mergedHeaders: Record<string, string> = {
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    'X-Requested-With': 'XMLHttpRequest',
    ...((headers as Record<string, string>) || {}),
  };

  if (!mergedHeaders.Authorization && !mergedHeaders.authorization && inMemoryAuthToken) {
    mergedHeaders.Authorization = `Bearer ${inMemoryAuthToken}`;
  }

  const res = await fetch(url, {
    credentials: 'include',
    ...(noCache ? { cache: 'no-store' as RequestCache } : {}),
    headers: mergedHeaders,
    ...rest,
  });

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const primary = data?.error || data?.message;
    const detail = data?.detail;
    const message =
      primary &&
      detail &&
      detail !== primary &&
      primary === 'Database Connection Error / Service Unavailable'
        ? `${primary}: ${detail}`
        : primary ||
          detail ||
          (res.status === 503
            ? 'Database Connection Error / Service Unavailable'
            : `HTTP ${res.status}`);
    throw new ApiError(message, res.status, data);
  }

  return data as T;
}

export interface AuthCapabilities {
  emailPassword: boolean;
  mobilePassword: boolean;
  emailOtp: boolean;
  whatsappOtp: boolean;
  smsProvider: 'firebase' | 'msg91';
  msg91Configured: boolean;
  firebaseAdminConfigured: boolean;
}

export interface TrackingResponse {
  bookingId?: string;
  status: string;
  etaMinutes?: number | null;
  providerLat?: number | null;
  providerLng?: number | null;
  patientLat?: number | null;
  patientLng?: number | null;
  currentLocationName?: string | null;
  maskedCallEnabled?: boolean;
  provider?: Record<string, any> | null;
}

export interface ProviderVisitsResponse {
  visits: Booking[];
  counts: { active: number; completed: number; cancelled: number; all: number };
  totalEarningsMonth: number;
}

export interface IpGeocodeResponse {
  success: boolean;
  latitude?: number;
  longitude?: number;
  city?: string;
  region?: string;
  postal?: string;
  source?: string;
  error?: string;
}

export const api = {
  // Health & DB Status
  checkHealth: () =>
    requestJson<{ status: string; service?: string; database?: string }>('/health', { noCache: true }),

  getDbStatus: () =>
    requestJson<{ isDbAvailable: boolean; error?: string }>('/db-status', { noCache: true }),

  cleanOperationalDb: () =>
    requestJson<{ success: boolean; message?: string; error?: string }>('/admin/clean-db', {
      method: 'POST',
    }),

  // Auth & Users
  getAuthCapabilities: () =>
    requestJson<{ success: boolean; capabilities: AuthCapabilities }>('/auth/capabilities', {
      noCache: true,
    }),

  getMe: () =>
    requestJson<{ success: boolean; user: Record<string, any>; token?: string }>('/auth/me', {
      noCache: true,
    }),

  syncUser: (payload: Record<string, any>) =>
    requestJson<any>('/users/sync', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  signupUser: (payload: Record<string, any>) =>
    requestJson<any>('/auth/signup', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  registerUser: (payload: Record<string, any>) =>
    requestJson<any>('/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  loginWithPassword: (identifier: string, password: string) =>
    requestJson<any>('/auth/login/password', {
      method: 'POST',
      body: JSON.stringify({ identifier, password }),
    }),

  requestOtp: (identifier: string, channel?: 'email' | 'whatsapp' | 'sms') =>
    requestJson<{
      success: boolean;
      channel: 'email' | 'whatsapp' | 'sms';
      mode: 'server_otp' | 'firebase_client';
      identifier: string;
      expiresInSeconds?: number;
      message?: string;
    }>('/auth/otp/request', {
      method: 'POST',
      body: JSON.stringify({ identifier, channel }),
    }),

  sendOtp: (identifier: string, role?: UserRole, channel?: 'email' | 'whatsapp' | 'sms') =>
    requestJson<{
      success: boolean;
      channel?: 'email' | 'whatsapp' | 'sms';
      mode?: 'server_otp' | 'firebase_client';
      identifier?: string;
      message?: string;
    }>('/auth/otp/request', {
      method: 'POST',
      body: JSON.stringify({ identifier, role, channel }),
    }),

  verifyOtp: (
    identifier: string,
    code: string,
    role?: UserRole,
    channel?: 'email' | 'whatsapp' | 'sms'
  ) =>
    requestJson<any>('/auth/otp/verify', {
      method: 'POST',
      body: JSON.stringify({ identifier, code, role, channel }),
    }),

  exchangeFirebaseToken: (idToken: string, role?: UserRole) =>
    requestJson<any>('/auth/firebase/exchange', {
      method: 'POST',
      body: JSON.stringify({ idToken, role }),
    }),

  forgotPassword: (identifier: string, channel?: 'email' | 'whatsapp' | 'sms') =>
    requestJson<{
      success: boolean;
      channel: 'email' | 'whatsapp' | 'sms';
      mode: 'server_otp' | 'firebase_client';
      identifier: string;
      message?: string;
    }>('/auth/password/forgot', {
      method: 'POST',
      body: JSON.stringify({ identifier, channel }),
    }),

  resetPassword: (
    identifier: string,
    code: string,
    newPassword: string,
    channel?: 'email' | 'whatsapp' | 'sms'
  ) =>
    requestJson<{ success: boolean; message?: string }>('/auth/password/reset', {
      method: 'POST',
      body: JSON.stringify({ identifier, code, newPassword, channel }),
    }),

  logout: (payload?: { userId?: string; providerId?: string; role?: UserRole }) =>
    requestJson<{ success: boolean }>('/auth/logout', {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),

  getPatientProfile: (params?: { uid?: string; email?: string; phone?: string }) => {
    const search = new URLSearchParams();
    if (params?.uid) search.set('uid', params.uid);
    if (params?.email) search.set('email', params.email);
    if (params?.phone) search.set('phone', params.phone);
    const qs = search.toString();
    return requestJson<Partial<PatientUser>>(`/patient/profile${qs ? `?${qs}` : ''}`, {
      noCache: true,
    });
  },

  updatePatientProfile: (payload: Record<string, any>) =>
    requestJson<any>('/users/profile', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  // Patient Prescriptions & Vitals History (MySQL)
  getPatientPrescriptions: (patientId: string, familyMemberId?: string) => {
    const qs = familyMemberId ? `?familyMemberId=${encodeURIComponent(familyMemberId)}` : '';
    return requestJson<{ success: boolean; prescriptions: PatientPrescriptionRecord[] }>(
      `/patients/${encodeURIComponent(patientId)}/prescriptions${qs}`,
      { noCache: true }
    );
  },

  createPatientPrescription: (
    patientId: string,
    payload: {
      medicationName: string;
      doctor?: string;
      dosage?: string;
      frequency?: string;
      durationDays?: number;
      instructions?: string;
      bookingId?: string;
      familyMemberId?: string;
    }
  ) =>
    requestJson<{ success: boolean; prescription: PatientPrescriptionRecord }>(
      `/patients/${encodeURIComponent(patientId)}/prescriptions`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  deletePatientPrescription: (patientId: string, rxId: string) =>
    requestJson<{ success: boolean }>(
      `/patients/${encodeURIComponent(patientId)}/prescriptions/${encodeURIComponent(rxId)}`,
      { method: 'DELETE' }
    ),

  getPatientVitals: (patientId: string) =>
    requestJson<{ success: boolean; vitals: PatientVitalRecord[] }>(
      `/patients/${encodeURIComponent(patientId)}/vitals`,
      { noCache: true }
    ),

  // Family Member Profiles (MySQL)
  getFamilyMembers: (uid: string) =>
    requestJson<{ success: boolean; familyMembers: FamilyMemberProfile[] }>(
      `/users/${encodeURIComponent(uid)}/family-members`,
      { noCache: true }
    ),

  createFamilyMember: (
    uid: string,
    payload: {
      name: string;
      relationship: string;
      gender?: string;
      dateOfBirth?: string;
      age?: number;
      bloodGroup?: string;
      allergies?: string;
      medicalHistory?: string;
    }
  ) =>
    requestJson<{ success: boolean; familyMember: FamilyMemberProfile }>(
      `/users/${encodeURIComponent(uid)}/family-members`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  updateFamilyMember: (
    uid: string,
    memberId: string,
    payload: Partial<{
      name: string;
      relationship: string;
      gender: string;
      dateOfBirth: string;
      age: number;
      bloodGroup: string;
      allergies: string;
      medicalHistory: string;
    }>
  ) =>
    requestJson<{ success: boolean; familyMember: FamilyMemberProfile }>(
      `/users/${encodeURIComponent(uid)}/family-members/${encodeURIComponent(memberId)}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    ),

  deleteFamilyMember: (uid: string, memberId: string) =>
    requestJson<{ success: boolean }>(
      `/users/${encodeURIComponent(uid)}/family-members/${encodeURIComponent(memberId)}`,
      { method: 'DELETE' }
    ),

  // User Addresses
  getUserAddresses: (uid: string) =>
    requestJson<SavedAddress[]>(`/users/${encodeURIComponent(uid)}/addresses`, { noCache: true }),

  addUserAddress: (uid: string, payload: Omit<SavedAddress, 'id'>) =>
    requestJson<SavedAddress>(`/users/${encodeURIComponent(uid)}/addresses`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  setDefaultUserAddress: (uid: string, addressId: string) =>
    requestJson<{ success: boolean; isPrimary?: boolean; isDefault?: boolean }>(
      `/users/${encodeURIComponent(uid)}/addresses/${encodeURIComponent(addressId)}/primary`,
      { method: 'PUT' }
    ),

  setPrimaryUserAddress: (uid: string, addressId: string) =>
    requestJson<{ success: boolean; isPrimary?: boolean; isDefault?: boolean }>(
      `/users/${encodeURIComponent(uid)}/addresses/${encodeURIComponent(addressId)}/primary`,
      { method: 'PUT' }
    ),

  deleteUserAddress: (uid: string, addressId: string) =>
    requestJson<{ success: boolean }>(
      `/users/${encodeURIComponent(uid)}/addresses/${encodeURIComponent(addressId)}`,
      { method: 'DELETE' }
    ),

  // Catalog & Stats
  getCategories: () =>
    requestJson<ServiceCategoryGroup[]>('/v1/categories', { noCache: true }),

  getCareDurations: () =>
    requestJson<CareDurationPlan[]>('/v1/care-durations', { noCache: true }),

  getServices: (categoryId?: string) => {
    const qs = categoryId ? `?categoryId=${encodeURIComponent(categoryId)}` : '';
    return requestJson<ServiceItem[]>(`/services${qs}`, { noCache: true });
  },

  getServiceById: (serviceId: string) =>
    requestJson<ServiceItem>(`/v1/services/${encodeURIComponent(serviceId)}`, { noCache: true }),

  createService: (service: ServiceItem) =>
    requestJson<ServiceItem>('/services', {
      method: 'POST',
      body: JSON.stringify(service),
    }),

  updateServicePricing: (serviceId: string, price: number, baseAmountLabel: string) =>
    requestJson<any>(`/services/${encodeURIComponent(serviceId)}/pricing`, {
      method: 'PUT',
      body: JSON.stringify({ price, baseAmountLabel }),
    }),

  deleteService: (serviceId: string) =>
    requestJson<{ success: boolean }>(`/services/${encodeURIComponent(serviceId)}`, {
      method: 'DELETE',
    }),

  getStats: () => requestJson<any>('/stats', { noCache: true }),

  // Providers & Specialists
  getProviders: () => requestJson<HealthcareProvider[]>('/providers', { noCache: true }),

  getSpecialists: (params?: {
    serviceId?: string;
    patientLat?: number | null;
    patientLng?: number | null;
    patientId?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.serviceId) qs.set('serviceId', params.serviceId);
    if (typeof params?.patientLat === 'number') qs.set('patientLat', String(params.patientLat));
    if (typeof params?.patientLng === 'number') qs.set('patientLng', String(params.patientLng));
    if (params?.patientId) qs.set('patientId', params.patientId);
    const query = qs.toString();
    return requestJson<any[] | { providers: any[]; count?: number }>(`/v1/specialists${query ? `?${query}` : ''}`, { noCache: true });
  },

  getEligibleProviders: (params: {
    serviceIds?: string[];
    patientLat?: number | null;
    patientLng?: number | null;
    bookingId?: string;
    patientId?: string;
    mode?: 'choose' | 'auto';
  }) => {
    const qs = new URLSearchParams();
    if (params.serviceIds && params.serviceIds.length > 0) {
      qs.set('serviceIds', params.serviceIds.join(','));
    }
    qs.set('mode', params.mode || 'choose');
    if (typeof params.patientLat === 'number') qs.set('patientLat', String(params.patientLat));
    if (typeof params.patientLng === 'number') qs.set('patientLng', String(params.patientLng));
    if (params.bookingId) qs.set('bookingId', params.bookingId);
    if (params.patientId) qs.set('patientId', params.patientId);
    return requestJson<any[] | { providers: any[]; count?: number }>(`/providers/eligible?${qs.toString()}`, { noCache: true });
  },

  toggleProviderAvailability: (providerId: string, isAvailable: boolean) =>
    requestJson<any>(`/providers/${encodeURIComponent(providerId)}/availability`, {
      method: 'PATCH',
      body: JSON.stringify({ isAvailable }),
    }),

  updateProviderProfile: (providerId: string, payload: Partial<HealthcareProvider>) =>
    requestJson<any>(`/providers/${encodeURIComponent(providerId)}/profile`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  updateProviderSkills: (providerId: string, badges: string[]) =>
    requestJson<any>('/provider/skills', {
      method: 'PATCH',
      body: JSON.stringify({ providerId, badges }),
    }),

  uploadProviderDocument: (providerId: string, docType: string, fileName: string) =>
    requestJson<any>(`/providers/${encodeURIComponent(providerId)}/documents`, {
      method: 'POST',
      body: JSON.stringify({ docType, fileName }),
    }),

  verifyProviderDocument: (docId: string, status: 'verified' | 'rejected', rejectionReason?: string) =>
    requestJson<any>(`/provider-documents/${encodeURIComponent(docId)}/verify`, {
      method: 'PATCH',
      body: JSON.stringify({ status, rejectionReason }),
    }),

  // Bookings & Visits
  getBookings: () => requestJson<Booking[]>('/bookings', { noCache: true }),

  getBooking: (bookingId: string) =>
    requestJson<Booking>(`/bookings/${encodeURIComponent(bookingId)}`, { noCache: true }),

  createBooking: (payload: Record<string, any>) =>
    requestJson<Booking>('/bookings', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateBookingStatus: (
    bookingId: string,
    payload: {
      status: string;
      vitalsRecorded?: Booking['vitalsRecorded'];
      progressChecklist?: any;
      adminOverride?: boolean;
    }
  ) =>
    requestJson<Booking>(`/bookings/${encodeURIComponent(bookingId)}/status`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  cancelVisit: (visitId: string, payload: Record<string, any>) =>
    requestJson<{ success?: boolean; booking?: Booking; error?: string }>(
      `/visits/${encodeURIComponent(visitId)}/cancel`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  acceptBooking: (bookingId: string, providerId: string) =>
    requestJson<Booking>(`/bookings/${encodeURIComponent(bookingId)}/accept`, {
      method: 'POST',
      body: JSON.stringify({ providerId }),
    }),

  providerCancelBooking: (bookingId: string, reason: string) =>
    requestJson<{ booking: Booking }>(`/bookings/${encodeURIComponent(bookingId)}/provider-cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  markBookingEnroute: (bookingId: string, etaMinutes: number = 18) =>
    requestJson<Booking>(`/bookings/${encodeURIComponent(bookingId)}/enroute`, {
      method: 'POST',
      body: JSON.stringify({ etaMinutes }),
    }),

  markBookingArrived: (bookingId: string) =>
    requestJson<Booking>(`/bookings/${encodeURIComponent(bookingId)}/arrived`, {
      method: 'POST',
    }),

  startBookingService: (bookingId: string, otp: string) =>
    requestJson<{ success: boolean; booking: Booking; error?: string }>(
      `/bookings/${encodeURIComponent(bookingId)}/start-service`,
      {
        method: 'POST',
        body: JSON.stringify({ otp }),
      }
    ),

  updateBookingItemStatus: (
    bookingId: string,
    itemId: string,
    status: 'Pending' | 'In Progress' | 'Completed'
  ) =>
    requestJson<Booking>(
      `/bookings/${encodeURIComponent(bookingId)}/items/${encodeURIComponent(itemId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      }
    ),

  verifyCheckoutOtpAndComplete: (bookingId: string, otp: string, notes?: string) =>
    requestJson<any>(`/bookings/${encodeURIComponent(bookingId)}/verify-checkout-otp`, {
      method: 'POST',
      body: JSON.stringify({ otp, notes }),
    }),

  completeBookingByProvider: (bookingId: string) =>
    requestJson<Booking>(`/bookings/${encodeURIComponent(bookingId)}/complete-provider`, {
      method: 'POST',
    }),

  completeBookingByPatient: (bookingId: string) =>
    requestJson<Booking>(`/bookings/${encodeURIComponent(bookingId)}/complete-patient`, {
      method: 'POST',
    }),

  getVisits: (params: { providerId?: string; status?: string; search?: string }) => {
    const qs = new URLSearchParams();
    if (params.providerId) qs.set('providerId', params.providerId);
    if (params.status) qs.set('status', params.status);
    if (params.search && params.search.trim()) qs.set('search', params.search.trim());
    return requestJson<ProviderVisitsResponse>(`/visits?${qs.toString()}`, { noCache: true });
  },

  getVisitDetail: (visitId: string, providerId?: string) => {
    const qs = new URLSearchParams();
    if (providerId) qs.set('providerId', providerId);
    const query = qs.toString();
    return requestJson<{ visit?: Booking | null }>(
      `/visits/${encodeURIComponent(visitId)}${query ? `?${query}` : ''}`,
      { noCache: true }
    );
  },

  // Dispatch & Live Tracking
  requestProviderForBooking: (bookingId: string, providerId: string) =>
    requestJson<any>(`/v1/bookings/${encodeURIComponent(bookingId)}/request-provider`, {
      method: 'POST',
      body: JSON.stringify({ providerId }),
    }),

  getBookingRequestStatus: (bookingId: string) =>
    requestJson<any>(`/v1/bookings/${encodeURIComponent(bookingId)}/request-status`, {
      noCache: true,
    }),

  respondToBookingRequest: (requestId: string, action: 'ACCEPT' | 'DECLINE', providerId?: string) =>
    requestJson<any>(`/v1/booking-requests/${encodeURIComponent(requestId)}/respond`, {
      method: 'POST',
      body: JSON.stringify({ action, providerId }),
    }),

  switchBookingToAuto: (bookingId: string) =>
    requestJson<any>(`/v1/bookings/${encodeURIComponent(bookingId)}/switch-to-auto`, {
      method: 'POST',
    }),

  retryBookingDispatch: (bookingId: string) =>
    requestJson<any>(`/v1/bookings/${encodeURIComponent(bookingId)}/retry-dispatch`, {
      method: 'POST',
    }),

  getProviderIncomingRequests: (providerId: string) =>
    requestJson<any[]>(`/v1/providers/${encodeURIComponent(providerId)}/incoming-requests`, {
      noCache: true,
    }),

  getLiveTracking: (bookingId: string) =>
    requestJson<TrackingResponse>(`/v1/tracking/${encodeURIComponent(bookingId)}`, {
      noCache: true,
    }),

  // Reviews, Payouts, Notifications, Geocode
  createReview: (payload: {
    bookingId?: string;
    patientId?: string;
    providerId: string;
    rating: number;
    comment?: string;
  }) =>
    requestJson<any>('/reviews', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createPayout: (payload: { providerId: string; amount: number; payoutMethod?: string }) =>
    requestJson<any>('/payouts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getNotifications: (userId: string) =>
    requestJson<{ notifications: AppNotification[] }>(
      `/users/${encodeURIComponent(userId)}/notifications`,
      { noCache: true }
    ),

  markNotificationRead: (notifId: string) =>
    requestJson<any>(`/notifications/${encodeURIComponent(notifId)}/read`, {
      method: 'PATCH',
    }),

  markAllNotificationsRead: (userId: string) =>
    requestJson<any>(`/users/${encodeURIComponent(userId)}/notifications/read-all`, {
      method: 'PATCH',
    }),

  clearUserNotifications: (userId: string) =>
    requestJson<any>(`/users/${encodeURIComponent(userId)}/notifications`, {
      method: 'DELETE',
    }),

  ipGeocode: () => requestJson<IpGeocodeResponse>('/geocode/ip', { noCache: true }),

  // Teleconsult Sessions
  getTeleconsultSession: (bookingId: string) =>
    requestJson<any>(`/teleconsult/sessions/booking/${encodeURIComponent(bookingId)}`, { noCache: true }),

  startTeleconsultSession: (sessionId: string) =>
    requestJson<any>(`/teleconsult/sessions/${encodeURIComponent(sessionId)}/start`, { method: 'PATCH' }),

  completeTeleconsultSession: (sessionId: string, payload?: { clinicalDirectives?: string; prescriptionNotes?: string }) =>
    requestJson<any>(`/teleconsult/sessions/${encodeURIComponent(sessionId)}/complete`, {
      method: 'PATCH',
      body: JSON.stringify(payload || {}),
    }),

  // Cart Synchronization (MySQL /api/cart)
  getCart: (userId: string) =>
    requestJson<any[]>(`/cart?userId=${encodeURIComponent(userId)}`, { noCache: true }),

  addCartItem: (payload: { userId?: string; serviceId: string; quantity?: number }) =>
    requestJson<any>('/cart/items', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateCartItem: (itemId: string, payload: { delta?: number; quantity?: number; userId?: string }) =>
    requestJson<any>(`/cart/items/${encodeURIComponent(itemId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  removeCartItem: (itemId: string, userId?: string) => {
    const qs = userId ? `?userId=${encodeURIComponent(userId)}` : '';
    return requestJson<{ success: boolean; id: string; deleted?: boolean }>(
      `/cart/items/${encodeURIComponent(itemId)}${qs}`,
      { method: 'DELETE' }
    );
  },

  clearCart: (userId: string) =>
    requestJson<{ success: boolean; deletedCount: number }>(`/cart?userId=${encodeURIComponent(userId)}`, {
      method: 'DELETE',
    }),

  // Prescription Upload (Multipart)
  uploadPrescriptionFile: (formData: FormData) =>
    requestJson<{ success: boolean; prescription: PatientPrescriptionRecord; fileUrl?: string; fileName?: string }>(
      '/prescriptions/upload',
      {
        method: 'POST',
        body: formData,
      }
    ),

  // App Feedback (Patient & Provider + Admin, Single-Record Upsert)
  getMyAppFeedback: (role?: 'patient' | 'provider') => {
    const qs = role ? `?role=${encodeURIComponent(role)}` : '';
    return requestJson<{ success: boolean; feedback: AppFeedback | null }>(
      `/feedback/app/me${qs}`,
      { noCache: true }
    );
  },

  submitAppFeedback: (payload: {
    userId?: string;
    userRole: 'patient' | 'provider';
    rating: number;
    category: string;
    comment?: string;
    appVersion?: string;
  }) =>
    requestJson<{ success: boolean; feedback: AppFeedback; isUpdated?: boolean }>('/feedback/app', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getAdminAppFeedback: (
    params?: { role?: 'patient' | 'provider' | 'all'; rating?: number | 'all' },
    token?: string
  ) => {
    const query = new URLSearchParams();
    if (params?.role && params.role !== 'all') query.set('role', params.role);
    if (params?.rating && params.rating !== 'all') query.set('rating', String(params.rating));
    const qs = query.toString();
    return requestJson<{
      feedback: AppFeedback[];
      total: number;
      averageRating: number | null;
      byRole: { patient: number; provider: number };
    }>(`/admin/feedback/app${qs ? `?${qs}` : ''}`, {
      noCache: true,
      ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
    });
  },

  // Per-Visit Provider Rating & Review
  submitVisitReview: (
    bookingId: string,
    payload: { rating: number; tags: string[]; reviewText?: string; patientId?: string },
    userId?: string
  ) =>
    requestJson<{
      success: boolean;
      review: VisitReview;
      providerStats?: { providerId: string; averageRating: number; totalReviews: number };
      booking?: Booking;
    }>(`/bookings/${encodeURIComponent(bookingId)}/review`, {
      method: 'POST',
      headers: userId ? { 'X-User-Id': userId } : undefined,
      body: JSON.stringify(payload),
    }),
};

function requestAdminJson<T>(
  path: string,
  token: string,
  options?: RequestInit & { noCache?: boolean }
): Promise<T> {
  return requestJson<T>(path, {
    ...options,
    noCache: options?.noCache ?? true,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(options?.headers || {}),
    },
  });
}

export const adminApi = {
  getBootstrapStatus: () =>
    requestJson<AdminBootstrapStatus>('/admin/auth/bootstrap-status', { noCache: true }),

  bootstrap: (payload: {
    name: string;
    email: string;
    password: string;
    passcode?: string;
    enable2fa?: boolean;
  }) =>
    requestJson<AdminAuthResponse>('/admin/auth/bootstrap', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  login: (payload: { identifier?: string; username?: string; email?: string; password: string }) =>
    requestJson<AdminAuthResponse>('/admin/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  requestEmailOtp: (email: string) =>
    requestJson<{ success: boolean; channel?: string; identifier?: string; message?: string }>(
      '/admin/auth/otp/request',
      {
        method: 'POST',
        body: JSON.stringify({ email }),
      }
    ),

  verifyEmailOtp: (email: string, code: string) =>
    requestJson<AdminAuthResponse>('/admin/auth/otp/verify', {
      method: 'POST',
      body: JSON.stringify({ email, code }),
    }),

  verify2fa: (payload: { challengeToken: string; code: string }) =>
    requestJson<AdminAuthResponse>('/admin/auth/2fa/verify', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  logout: () =>
    requestJson<{ success: boolean }>('/admin/auth/logout', {
      method: 'POST',
    }),

  getMe: (token: string) => requestAdminJson<AdminPrincipal>('/admin/auth/me', token),

  setup2fa: (token: string) =>
    requestAdminJson<{ secret: string; otpauthUri: string; issuer: string }>(
      '/admin/auth/2fa/setup',
      token,
      { method: 'POST' }
    ),

  enable2fa: (token: string, code: string) =>
    requestAdminJson<{ success: boolean; is2faEnabled: boolean }>(
      '/admin/auth/2fa/enable',
      token,
      { method: 'POST', body: JSON.stringify({ code }) }
    ),

  disable2fa: (token: string, code: string) =>
    requestAdminJson<{ success: boolean; is2faEnabled: boolean }>(
      '/admin/auth/2fa/disable',
      token,
      { method: 'POST', body: JSON.stringify({ code }) }
    ),

  getOverviewMetrics: (token: string) =>
    requestAdminJson<AdminOverviewMetrics>('/admin/overview/metrics', token),

  getVerificationQueue: (
    token: string,
    params?: { status?: string; search?: string; page?: number; limit?: number }
  ) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.search) qs.set('search', params.search);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.limit) qs.set('limit', String(params.limit));
    return requestAdminJson<{ items: AdminProviderItem[] } & AdminPagination>(
      `/admin/providers/verification-queue?${qs.toString()}`,
      token
    );
  },

  verifyProvider: (
    token: string,
    providerId: string,
    payload: {
      verificationStatus: string;
      rejectionReason?: string;
      licenseExpiresAt?: string;
      commissionRatePct?: number;
      notes?: string;
    }
  ) =>
    requestAdminJson<{ success: boolean; providerId: string; verificationStatus: string }>(
      `/admin/providers/${encodeURIComponent(providerId)}/verify`,
      token,
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  verifyProviderDocument: (
    token: string,
    providerId: string,
    docId: string,
    payload: {
      status: 'verified' | 'rejected' | 'pending_review';
      rejectionReason?: string;
      documentExpiryDate?: string;
      reviewNotes?: string;
    }
  ) =>
    requestAdminJson<{ success: boolean; documentId: string; status: string }>(
      `/admin/providers/${encodeURIComponent(providerId)}/documents/${encodeURIComponent(docId)}`,
      token,
      { method: 'PATCH', body: JSON.stringify(payload) }
    ),

  verifyProviderBank: (
    token: string,
    providerId: string,
    payload: {
      accountHolderName: string;
      accountNumber?: string;
      ifscCode: string;
      upiId?: string;
      panNumber: string;
      pennyDropStatus?: 'pending' | 'verified' | 'failed';
    }
  ) =>
    requestAdminJson<{ success: boolean; bankAccount: any }>(
      `/admin/providers/${encodeURIComponent(providerId)}/verify-bank`,
      token,
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  getBookings: (
    token: string,
    params?: { bucket?: string; search?: string; page?: number; limit?: number }
  ) => {
    const qs = new URLSearchParams();
    if (params?.bucket) qs.set('bucket', params.bucket);
    if (params?.search) qs.set('search', params.search);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.limit) qs.set('limit', String(params.limit));
    return requestAdminJson<{ items: AdminBookingItem[] } & AdminPagination>(
      `/admin/bookings?${qs.toString()}`,
      token
    );
  },

  getBookingTimeline: (token: string, bookingId: string) =>
    requestAdminJson<AdminBookingTimelineResponse>(
      `/admin/bookings/${encodeURIComponent(bookingId)}/timeline`,
      token
    ),

  reassignBooking: (
    token: string,
    bookingId: string,
    payload: { providerId?: string; mode: 'AUTO' | 'MANUAL'; reason?: string }
  ) =>
    requestAdminJson<any>(
      `/admin/bookings/${encodeURIComponent(bookingId)}/reassign`,
      token,
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  overrideBookingStatus: (
    token: string,
    bookingId: string,
    payload: { status: string; reason: string }
  ) =>
    requestAdminJson<{ success: boolean; bookingId: string; previousStatus: string; status: string }>(
      `/admin/bookings/${encodeURIComponent(bookingId)}/override-status`,
      token,
      { method: 'PATCH', body: JSON.stringify(payload) }
    ),

  getUsers: (
    token: string,
    params?: { role?: string; status?: string; search?: string; page?: number; limit?: number }
  ) => {
    const qs = new URLSearchParams();
    if (params?.role) qs.set('role', params.role);
    if (params?.status) qs.set('status', params.status);
    if (params?.search) qs.set('search', params.search);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.limit) qs.set('limit', String(params.limit));
    return requestAdminJson<{ items: AdminUserItem[] } & AdminPagination>(
      `/admin/users?${qs.toString()}`,
      token
    );
  },

  updateUserStatus: (
    token: string,
    uid: string,
    payload: { accountStatus: 'active' | 'suspended' | 'deactivated'; reason?: string }
  ) =>
    requestAdminJson<{ success: boolean; uid: string; accountStatus: string }>(
      `/admin/users/${encodeURIComponent(uid)}/status`,
      token,
      { method: 'PATCH', body: JSON.stringify(payload) }
    ),

  upsertStaff: (
    token: string,
    payload: { name: string; email: string; adminRole: AdminRole; password?: string }
  ) =>
    requestAdminJson<{ success: boolean; staff: any }>('/admin/staff', token, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getCatalogServices: (
    token: string,
    params?: { category?: string; search?: string; page?: number; limit?: number }
  ) => {
    const qs = new URLSearchParams();
    if (params?.category) qs.set('category', params.category);
    if (params?.search) qs.set('search', params.search);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.limit) qs.set('limit', String(params.limit));
    return requestAdminJson<
      { items: AdminCatalogItem[]; categories: AdminCatalogCategory[] } & AdminPagination
    >(`/admin/catalog/services?${qs.toString()}`, token);
  },

  createCatalogService: (token: string, payload: Record<string, any>) =>
    requestAdminJson<{ success: boolean; id: string; name: string; price: number }>(
      '/admin/catalog/services',
      token,
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  updateCatalogService: (token: string, serviceId: string, payload: Record<string, any>) =>
    requestAdminJson<{
      success: boolean;
      id: string;
      price: number;
      baseAmountLabel: string;
      duration: string;
      requiresPrescription: boolean;
    }>(`/admin/catalog/services/${encodeURIComponent(serviceId)}`, token, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteCatalogService: (token: string, serviceId: string) =>
    requestAdminJson<{ success: boolean; id: string; deleted: boolean }>(
      `/admin/catalog/services/${encodeURIComponent(serviceId)}`,
      token,
      { method: 'DELETE' }
    ),

  getAuditLogs: (
    token: string,
    params?: { targetType?: string; action?: string; search?: string; page?: number; limit?: number }
  ) => {
    const qs = new URLSearchParams();
    if (params?.targetType) qs.set('targetType', params.targetType);
    if (params?.action) qs.set('action', params.action);
    if (params?.search) qs.set('search', params.search);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.limit) qs.set('limit', String(params.limit));
    return requestAdminJson<{ items: AdminAuditLogItem[] } & AdminPagination>(
      `/admin/audit-logs?${qs.toString()}`,
      token
    );
  },
};

