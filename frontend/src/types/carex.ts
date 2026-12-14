export type ServiceCategory = 
  | 'all'
  | 'emergency_consult'
  | 'clinical_procedures'
  | 'daily_attendant'
  | 'recovery_physio'
  | 'diagnostics_pharmacy'
  | 'basic_nursing'
  | 'post_hospital_recovery'
  | 'elderly_care'
  | 'rehab_support'
  | 'diagnostic_assistance'
  | 'emergency_support'
  | 'add_on_services'
  | 'nursing' 
  | 'doctor' 
  | 'physiotherapy' 
  | 'diagnostics' 
  | 'equipment_mothercare'
  | string;

export type ServiceType = 'Home Visit' | 'Clinic Visit' | 'Teleconsult';

export interface ServiceCategoryGroup {
  id: number | string;
  categoryCode: string;
  subCategoryName: string;
  consumerGroupTitle: string;
  consumerGroupSubtitle?: string;
  iconSlug?: string;
  name: string;
  title: string;
  description?: string;
}

export interface CareDurationPlan {
  id: string;
  durationName: string;
  laymanLabel: string;
  useCaseBadge: string;
  pricingMode: 'base_price' | 'flat_surcharge' | 'percentage_discount';
  surchargeInr: number;
  discountPct: number;
  billingDaysMultiplier: number;
  sortOrder: number;
  isActive: boolean;
}

export interface ServiceItem {
  id: string;
  name: string;
  laymanTitle?: string;
  laymanSubtitle?: string;
  title?: string;
  subtitle?: string;
  category: ServiceCategory;
  categoryCode?: string;
  categoryId?: number;
  subCategory?: string;
  subCategoryName?: string;
  consumerGroupTitle?: string;
  consumerGroupSubtitle?: string;
  iconSlug?: string;
  searchSynonyms?: string;
  price: number;
  baseAmountLabel: string; // e.g. "per visit", "per session", "per 4-hr shift"
  duration: string;
  serviceType: ServiceType;
  description: string;
  includes: string[];
  popular?: boolean;
  requiresPrescription?: boolean;
  isPriceOnRequest?: boolean;
  priority?: string;
  iconName?: string;
  requiredSkills?: string[];
}

export interface ServiceBookingItem {
  service: ServiceItem;
  assignedProviderId?: string;
  assignedProviderName?: string;
  assignedProviderTitle?: string;
  price: number;
}

export interface MultiServiceCart {
  items: ServiceBookingItem[];
  isCombinedProviderMode: boolean;
  combinedProviderId?: string;
  combinedProviderName?: string;
  totalPrice: number;
  totalDurationMins: number;
}

export type BookingStatus = 
  | 'requested'
  | 'accepted'
  | 'enroute'
  | 'no_provider_available'
  | 'confirmed'
  | 'searching'
  | 'assigning'
  | 'awaiting_provider_approval'
  | 'reassigning'
  | 'provider_cancelled'
  | 'assigned'
  | 'on_the_way'
  | 'en_route'
  | 'arriving'
  | 'arrived'
  | 'service_started'
  | 'in_progress'
  | 'awaiting_completion_confirmation'
  | 'completed'
  | 'cancelled';

export interface BookingAddon {
  id: string;
  name: string;
  price: number;
  description: string;
}

export type PaymentMethod = 'upi' | 'card' | 'net_banking' | 'wallet' | 'insurance' | 'cash';

export interface BookingItemRecord {
  id: string;
  serviceId: string;
  title: string;
  subtitle?: string;
  price: number;
  quantity: number;
  status: 'pending' | 'in_progress' | 'completed';
  category?: string;
  unit?: string;
}

export interface Booking {
  id: string; // e.g. "CX-2026-4821"
  patientId?: string;
  patientUserId?: string;
  familyMemberId?: string | null;
  patientRelationship?: string;
  isFamilyBooking?: boolean;
  serviceId: string;
  serviceName: string;
  category: ServiceCategory;
  serviceType: ServiceType;
  patientName: string;
  patientAge: number;
  patientPhone: string;
  patientAddress: string;
  addressId?: string | null;
  patientLat?: number | null;
  patientLng?: number | null;
  date: string;
  timeSlot: string;
  status: BookingStatus;
  basePrice: number;
  addons: BookingAddon[];
  platformFee: number;
  discount: number;
  totalAmount: number;
  paymentMethod: PaymentMethod;
  paymentStatus: 'paid' | 'pending' | 'refunded' | 'insurance_claim_filed';
  cancelledBy?: string | null;
  cancelledAt?: string | null;
  cancelReason?: string | null;
  providerId?: string | null;
  providerName?: string | null;
  providerPhone?: string | null;
  providerTitle?: string | null;
  providerAvatar?: string | null;
  providerRating?: number | null;
  providerReviewCount?: number | null;
  providerExperienceYears?: number | null;
  providerSkills?: string[];
  providerQualifications?: string | null;
  maskedCallEnabled?: boolean;
  statusMessage?: string;
  requestExpiresAt?: string | null;
  medicalNotes?: string;
  prescriptionUrl?: string | null;
  prescriptionFileName?: string | null;
  prescriptions?: PatientPrescriptionRecord[];
  intakeIntent?: string;
  careDuration?: string;
  patientGender?: string;
  recentlyDischarged?: string;
  mobilityStatus?: string;
  liftAvailability?: string;
  landmark?: string;
  emergencyContactPhone?: string;
  otpCode?: string | null;
  startServiceOtp?: string | null;
  completeServiceOtp?: string | null;
  start_otp?: string | null;
  visit_otp?: string | null;
  has_review?: boolean;
  hasReview?: boolean;
  review?: VisitReview | null;
  isCompletedByProvider?: boolean;
  completedByProviderAt?: string;
  isCompletedByPatient?: boolean;
  completedByPatientAt?: string;
  serviceStartedAt?: string;
  serviceEndedAt?: string | null;
  currentEtaMinutes?: number;
  assignmentMode?: 'AUTO' | 'MANUAL';
  approvalStatus?: 'pending' | 'approved' | 'rejected';
  bookingItems?: BookingItemRecord[];
  progressChecklist?: {
    vitalsChecked: boolean;
    medicationAdministered: boolean;
    dressingCompleted: boolean;
  };
  createdAt: string;
  dispatchOutcome?: string;
  dispatchAttempts?: {
    id: string;
    providerId?: string | null;
    attemptNumber: number;
    passNumber: number;
    outcome: string;
    requestedAt?: string | null;
    expiresAt?: string | null;
    respondedAt?: string | null;
  }[];
  otpVerified?: boolean;
  otpVerifiedAt?: string | null;
  providerPayout?: number;
  vitalsRecorded?: {
    bloodPressure?: string;
    pulseRate?: string;
    temperature?: string;
    spO2?: string;
    bloodSugar?: string;
    nurseNotes?: string;
    recordedAt?: string;
  };
}

export type ProviderSpecialty = 
  | 'Registered Nurse (RN)' 
  | 'Senior Registered Nurse (RN)'
  | 'Critical Care Paramedic (EMT-P)'
  | 'Pediatric & Clinical Nurse (RN)'
  | 'Registered Nurse (RN) - Wound Care Specialist'
  | 'General Physician (MD)' 
  | 'Licensed Physiotherapist' 
  | 'Phlebotomist / Lab Tech'
  | 'Pediatric Nurse';

export interface ProviderDocument {
  id: string;
  docType: 'Medical License' | 'Government ID' | 'BLS / CPR Certification' | 'Malpractice Insurance';
  fileName: string;
  uploadedAt: string;
  status: 'verified' | 'pending_review' | 'rejected';
  rejectionReason?: string;
  expiryDate?: string;
}

export interface HealthcareProvider {
  id: string;
  name: string;
  title: ProviderSpecialty;
  avatar: string;
  rating: number;
  reviewCount: number;
  experienceYears: number;
  distanceKm: number;
  etaMinutes: number;
  isAvailable: boolean;
  isDispatchEligible?: boolean;
  verificationStatus?: string;
  currentLocationName: string;
  latitude?: number | null;
  longitude?: number | null;
  badges: string[];
  hourlyRate: number;
  completedVisits: number;
  phone: string;
  email: string;
  bio: string;
  dateOfBirth?: string;
  age?: number;
  documents: ProviderDocument[];
  pendingPayout: number;
  totalEarningsMonth: number;
  skills?: string[];
  matchedSkills?: string[];
  matchScore?: number;
}

export interface PatientDemandPoint {
  id: string;
  lat?: number | null;
  lng?: number | null;
  isWithinRadius: boolean; // <= 10km vs > 10km
  areaName?: string;       // Explicit name for outer high-demand zones
  demandLevel: 'normal' | 'surge' | 'high';
  patientName?: string;
  requestedProcedure?: string;
  distanceKm?: number;
  etaMinutes?: number;
  surgeMultiplier?: string;
}

export type UserRole = 'patient' | 'provider' | 'admin';

export interface PatientVitalRecord {
  id: string;
  patientId?: string;
  bookingId?: string | null;
  bloodPressureSys?: number | null;
  bloodPressureDia?: number | null;
  bloodPressure?: string | null;
  heartRate?: number | null;
  temperatureC?: number | null;
  temperatureF?: number | null;
  spO2?: number | null;
  glucoseMgDl?: number | null;
  notes?: string;
  recordedAt?: string | null;
}

export interface PatientPrescriptionRecord {
  id: string;
  bookingId?: string | null;
  patientId?: string;
  familyMemberId?: string | null;
  patientName?: string;
  relationship?: string;
  isSelf?: boolean;
  providerId?: string | null;
  name?: string;
  medicationName?: string;
  dosage?: string;
  frequency?: string;
  doctor: string;
  instructions?: string;
  durationDays?: number;
  issuedAt?: string | null;
  date: string;
  fileUrl?: string | null;
  fileName?: string | null;
}

export interface VisitMedicalNoteRecord {
  id: string;
  source: 'visit_note' | 'vitals' | string;
  bookingId?: string | null;
  serviceName?: string;
  providerName?: string;
  note: string;
  status?: string;
  recordedAt?: string | null;
  readOnly: true;
}

export interface FamilyMemberProfile {
  id: string;
  userId?: string;
  name: string;
  relationship: 'father' | 'mother' | 'spouse' | 'child' | 'sibling' | 'other' | string;
  gender?: string;
  dateOfBirth?: string | null;
  age?: number | null;
  bloodGroup?: string;
  allergies?: string;
  medicalHistory?: string;
  createdAt?: string | null;
}

export interface PatientUser {
  id: string;
  name: string;
  email: string;
  phone: string;
  avatar: string;
  address: string;
  landmark?: string;
  latitude?: number | null;
  longitude?: number | null;
  age?: number;
  gender?: string;
  dateOfBirth?: string;
  bloodGroup?: string;
  allergies?: string;
  medicalHistory?: string;
  visitMedicalHistory?: VisitMedicalNoteRecord[];
  emergencyContact: {
    name: string;
    relationship: string;
    phone: string;
  };
  insuranceProvider?: string;
  insurancePolicyNumber?: string;
  prescriptions?: PatientPrescriptionRecord[];
}

export interface AppNotification {
  id: string;
  userId?: string;
  title: string;
  body: string;
  type?: 'dispatch' | 'vitals' | 'booking' | 'emergency' | 'general' | string;
  isRead: boolean;
  createdAt?: string;
  bookingId?: string;
}

export interface SavedAddress {
  id: string;
  label: 'HOME' | 'WORK' | 'OTHER' | string;
  address: string;
  fullAddress?: string;
  landmark?: string;
  latitude?: number | null;
  longitude?: number | null;
  isDefault?: boolean;
  isPrimary?: boolean;
}

export interface VisitReview {
  id: string;
  bookingId: string;
  patientId?: string;
  providerId?: string;
  rating: number;
  tags: string[];
  reviewText?: string | null;
  createdAt?: string | null;
}

export interface AppFeedback {
  id: string;
  userId: string;
  userRole: 'patient' | 'provider' | string;
  userName?: string | null;
  userEmail?: string | null;
  userPhone?: string | null;
  rating: number;
  category: string;
  comment?: string | null;
  appVersion?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}
