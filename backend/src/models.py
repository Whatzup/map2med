from sqlalchemy import (
    BigInteger,
    Boolean,
    Column,
    Date,
    DateTime,
    Enum,
    ForeignKey,
    Index,
    Integer,
    JSON,
    Numeric,
    String,
    Text,
    Time,
    TIMESTAMP,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.mysql import LONGTEXT
from sqlalchemy.orm import relationship
from sqlalchemy.sql import func

from src.database import Base


# ---------------------------------------------------------------------------
# 1. Core Identity, Auth & Configuration Models
# ---------------------------------------------------------------------------


class User(Base):
    __tablename__ = "users"

    uid = Column(String(255), primary_key=True)
    email = Column(String(255), unique=True, nullable=False)
    name = Column(String(255), nullable=False)
    phone = Column(String(100), nullable=True)
    role = Column(Enum("patient", "provider", "admin"), nullable=False, server_default=text("'patient'"))
    admin_role = Column(
        Enum("super_admin", "clinical_verifier", "dispatch_ops", "finance_admin", "support_agent"),
        nullable=True,
    )
    account_status = Column(
        Enum("active", "suspended", "deactivated"),
        nullable=False,
        server_default=text("'active'"),
    )
    password_hash = Column(String(255), nullable=True)
    totp_secret = Column(String(64), nullable=True)
    is_2fa_enabled = Column(Boolean, nullable=False, server_default=text("0"))
    suspended_reason = Column(Text, nullable=True)
    suspended_at = Column(DateTime, nullable=True)
    last_login_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, nullable=True, server_default=func.now())

    logins = relationship("UserLogin", back_populates="user", cascade="all, delete-orphan")
    patient_profiles = relationship("Patient", back_populates="user", cascade="all, delete-orphan")
    saved_addresses = relationship("UserAddress", back_populates="user", cascade="all, delete-orphan")
    provider_record = relationship("Provider", back_populates="user", foreign_keys="Provider.user_id", uselist=False, cascade="all, delete-orphan")
    notifications = relationship("Notification", back_populates="user", cascade="all, delete-orphan")
    cart_items = relationship("CartItem", back_populates="user", cascade="all, delete-orphan")


class AdminPermission(Base):
    __tablename__ = "admin_permissions"
    __table_args__ = (UniqueConstraint("role_name", "resource", "action", name="uk_admin_perm_role_res_act"),)

    id = Column(Integer, primary_key=True, autoincrement=True)
    role_name = Column(String(64), nullable=False)
    resource = Column(String(64), nullable=False)
    action = Column(String(64), nullable=False)
    created_at = Column(DateTime, nullable=True, server_default=func.now())


class AdminAuditLog(Base):
    __tablename__ = "admin_audit_logs"
    __table_args__ = (
        Index("idx_audit_target", "target_type", "target_id"),
        Index("idx_audit_actor_created", "actor_user_id", "created_at"),
    )

    id = Column(String(255), primary_key=True)
    actor_user_id = Column(String(255), ForeignKey("users.uid", ondelete="SET NULL"), nullable=True)
    actor_role = Column(String(64), nullable=False)
    action = Column(String(100), nullable=False)
    target_type = Column(String(64), nullable=False)
    target_id = Column(String(255), nullable=False)
    before_state = Column(JSON, nullable=True)
    after_state = Column(JSON, nullable=True)
    reason = Column(Text, nullable=True)
    ip_address = Column(String(45), nullable=True)
    user_agent = Column(String(255), nullable=True)
    created_at = Column(DateTime, nullable=False, server_default=func.now())


class AuthOtp(Base):
    __tablename__ = "auth_otps"

    id = Column(String(64), primary_key=True)
    identifier = Column(String(120), nullable=False)
    otp_code = Column(String(10), nullable=False)
    expires_at = Column(TIMESTAMP, nullable=False)
    attempts = Column(Integer, nullable=True, server_default=text("0"))
    is_used = Column(Boolean, nullable=True, server_default=text("0"))
    created_at = Column(TIMESTAMP, nullable=True, server_default=func.now())


class UserLogin(Base):
    __tablename__ = "user_logins"

    id = Column(String(255), primary_key=True)
    user_id = Column(String(255), ForeignKey("users.uid", ondelete="CASCADE"), nullable=False)
    login_at = Column(DateTime, nullable=True, server_default=func.now())
    ip_address = Column(String(100), nullable=True)
    user_agent = Column(Text, nullable=True)
    status = Column(String(50), nullable=False, server_default=text("'success'"))

    user = relationship("User", back_populates="logins")


class AppConfig(Base):
    __tablename__ = "app_config"

    config_key = Column(String(100), primary_key=True)
    config_value = Column(Text, nullable=False)
    updated_at = Column(DateTime, nullable=True, server_default=func.now(), onupdate=func.now())


class NotificationTemplate(Base):
    __tablename__ = "notification_templates"

    template_key = Column(String(100), primary_key=True)
    channel = Column(Enum("in_app", "push_fcm", "sms", "whatsapp"), primary_key=True, server_default=text("'in_app'"))
    title_template = Column(String(255), nullable=False)
    body_template = Column(Text, nullable=False)
    is_active = Column(Boolean, nullable=False, server_default=text("1"))


# ---------------------------------------------------------------------------
# 2. Zones, Partners & Clinical Reference Catalogs
# ---------------------------------------------------------------------------


class ServiceZone(Base):
    __tablename__ = "service_zones"

    id = Column(String(100), primary_key=True)
    zone_name = Column(String(255), nullable=False)
    city = Column(String(100), nullable=False, server_default=text("'Gurugram'"))
    center_lat = Column(Numeric(10, 7), nullable=False)
    center_lng = Column(Numeric(10, 7), nullable=False)
    radius_km = Column(Numeric(5, 2), nullable=False, server_default=text("10.00"))
    base_eta_buffer_mins = Column(Integer, nullable=False, server_default=text("15"))
    is_active = Column(Boolean, nullable=False, server_default=text("1"))


class PartnerHospital(Base):
    __tablename__ = "partner_hospitals"

    id = Column(String(100), primary_key=True)
    hospital_name = Column(String(255), nullable=False)
    er_hotline_phone = Column(String(100), nullable=False)
    address = Column(Text, nullable=False)
    latitude = Column(Numeric(10, 7), nullable=False)
    longitude = Column(Numeric(10, 7), nullable=False)
    has_icu_beds_available = Column(Boolean, nullable=False, server_default=text("1"))
    has_cath_lab = Column(Boolean, nullable=False, server_default=text("1"))


class PartnerLab(Base):
    __tablename__ = "partner_labs"

    id = Column(String(100), primary_key=True)
    lab_name = Column(String(255), nullable=False)
    nabl_accreditation_no = Column(String(100), nullable=False)
    contact_phone = Column(String(100), nullable=False)
    address = Column(Text, nullable=False)
    latitude = Column(Numeric(10, 7), nullable=False)
    longitude = Column(Numeric(10, 7), nullable=False)
    is_active = Column(Boolean, nullable=False, server_default=text("1"))


class ServiceCategory(Base):
    __tablename__ = "service_categories"
    __table_args__ = (UniqueConstraint("category_code", "sub_category_name", name="uk_category_sub"),)

    id = Column(Integer, primary_key=True, autoincrement=True)
    category_code = Column(String(100), nullable=False)
    sub_category_name = Column(String(100), nullable=False)
    consumer_group_title = Column(String(150), nullable=True)
    consumer_group_subtitle = Column(String(255), nullable=True)
    icon_slug = Column(String(100), nullable=True)

    services = relationship("ServicePricing", back_populates="category")


Category = ServiceCategory


class CareDurationPlan(Base):
    __tablename__ = "care_duration_plans"

    id = Column(String(50), primary_key=True)
    duration_name = Column(String(100), nullable=False)
    layman_label = Column(String(150), nullable=False)
    use_case_badge = Column(String(100), nullable=False)
    pricing_mode = Column(Enum("base_price", "flat_surcharge", "percentage_discount"), nullable=False)
    surcharge_inr = Column(Numeric(10, 2), nullable=False, server_default=text("0.00"))
    discount_pct = Column(Numeric(5, 2), nullable=False, server_default=text("0.00"))
    billing_days_multiplier = Column(Integer, nullable=False, server_default=text("1"))
    sort_order = Column(Integer, nullable=False, server_default=text("1"))
    is_active = Column(Boolean, nullable=False, server_default=text("1"))


class ClinicalSkill(Base):
    __tablename__ = "clinical_skills"

    id = Column(String(100), primary_key=True)
    skill_name = Column(String(255), nullable=False)
    requires_license_verification = Column(Boolean, nullable=False, server_default=text("1"))
    created_at = Column(DateTime, nullable=True, server_default=func.now())


class ConsumableCatalog(Base):
    __tablename__ = "consumable_catalog"

    id = Column(String(100), primary_key=True)
    item_name = Column(String(255), nullable=False)
    sku_code = Column(String(100), unique=True, nullable=False)
    item_type = Column(Enum("single_use_sterile", "medication", "rental_equipment"), nullable=False, server_default=text("'single_use_sterile'"))
    unit_cost_inr = Column(Integer, nullable=False, server_default=text("0"))
    billable_price_inr = Column(Integer, nullable=False, server_default=text("0"))


class PricingRule(Base):
    __tablename__ = "pricing_rules"

    id = Column(String(100), primary_key=True)
    rule_name = Column(String(255), nullable=False)
    rule_type = Column(Enum("platform_fee", "night_surge", "emergency_Immediate_fee", "weekend_surcharge", "distance_per_km"), nullable=False)
    calculation_mode = Column(Enum("flat", "percentage"), nullable=False, server_default=text("'flat'"))
    amount_value = Column(Numeric(10, 2), nullable=False)
    applicable_start_time = Column(Time, nullable=True)
    applicable_end_time = Column(Time, nullable=True)
    is_active = Column(Boolean, nullable=False, server_default=text("1"))


class BookingTimeSlot(Base):
    __tablename__ = "booking_time_slots"

    id = Column(String(100), primary_key=True)
    slot_label = Column(String(100), nullable=False)
    slot_type = Column(Enum("immediate", "scheduled"), nullable=False, server_default=text("'scheduled'"))
    start_hour = Column(Time, nullable=True)
    end_hour = Column(Time, nullable=True)
    surcharge_rule_id = Column(String(100), ForeignKey("pricing_rules.id", ondelete="SET NULL"), nullable=True)
    sort_order = Column(Integer, nullable=False, server_default=text("1"))
    is_active = Column(Boolean, nullable=False, server_default=text("1"))


# ---------------------------------------------------------------------------
# 3. Service Catalog & Service Mapping Models
# ---------------------------------------------------------------------------


class ServicePricing(Base):
    __tablename__ = "service_pricing"

    id = Column(String(255), primary_key=True)
    category_id = Column(Integer, ForeignKey("service_categories.id"), nullable=False)
    name = Column(String(255), nullable=False)
    layman_title = Column(String(255), nullable=True)
    layman_subtitle = Column(String(255), nullable=True)
    price = Column(Integer, nullable=False)
    base_amount_label = Column(String(100), nullable=False)
    duration = Column(String(100), nullable=False)
    service_type = Column(String(100), nullable=False)
    description = Column(Text, nullable=False)
    search_synonyms = Column(Text, nullable=True)
    popular = Column(Boolean, nullable=True, server_default=text("0"))
    requires_prescription = Column(Boolean, nullable=True, server_default=text("0"))
    is_price_on_request = Column(Boolean, nullable=False, server_default=text("0"))
    priority = Column(String(50), nullable=True)
    created_at = Column(DateTime, nullable=True, server_default=func.now())

    category = relationship("ServiceCategory", back_populates="services")
    includes = relationship("ServiceInclude", back_populates="service", cascade="all, delete-orphan")


class ServiceInclude(Base):
    __tablename__ = "service_includes"

    id = Column(Integer, primary_key=True, autoincrement=True)
    service_id = Column(String(255), ForeignKey("service_pricing.id", ondelete="CASCADE"), nullable=False)
    included_item = Column(String(255), nullable=False)

    service = relationship("ServicePricing", back_populates="includes")


class ServiceAllowedDuration(Base):
    __tablename__ = "service_allowed_durations"

    service_id = Column(String(255), ForeignKey("service_pricing.id", ondelete="CASCADE"), primary_key=True)
    duration_plan_id = Column(String(50), ForeignKey("care_duration_plans.id", ondelete="CASCADE"), primary_key=True)
    is_default_selection = Column(Boolean, nullable=False, server_default=text("0"))


class ServiceChecklistTemplate(Base):
    __tablename__ = "service_checklist_templates"

    id = Column(Integer, primary_key=True, autoincrement=True)
    service_id = Column(String(255), ForeignKey("service_pricing.id", ondelete="CASCADE"), nullable=False)
    step_order = Column(Integer, nullable=False)
    step_title = Column(String(255), nullable=False)
    requires_photo_proof = Column(Boolean, nullable=False, server_default=text("0"))
    requires_vitals_entry = Column(Boolean, nullable=False, server_default=text("0"))
    is_mandatory = Column(Boolean, nullable=False, server_default=text("1"))


class ServiceRequiredConsumable(Base):
    __tablename__ = "service_required_consumables"

    service_id = Column(String(255), ForeignKey("service_pricing.id", ondelete="CASCADE"), primary_key=True)
    consumable_id = Column(String(100), ForeignKey("consumable_catalog.id", ondelete="CASCADE"), primary_key=True)
    qty_required = Column(Integer, nullable=False, server_default=text("1"))
    is_included_in_base_price = Column(Boolean, nullable=False, server_default=text("1"))


class ServiceRequiredSkill(Base):
    __tablename__ = "service_required_skills"

    service_id = Column(String(255), ForeignKey("service_pricing.id", ondelete="CASCADE"), primary_key=True)
    skill_id = Column(String(100), ForeignKey("clinical_skills.id", ondelete="CASCADE"), primary_key=True)
    minimum_proficiency = Column(Enum("junior", "experienced", "specialist"), nullable=False, server_default=text("'junior'"))


class SymptomTriageMap(Base):
    __tablename__ = "symptom_triage_map"

    id = Column(Integer, primary_key=True, autoincrement=True)
    symptom_keyword = Column(String(255), nullable=False)
    patient_prompt_question = Column(String(255), nullable=False)
    recommended_service_id = Column(String(255), ForeignKey("service_pricing.id", ondelete="CASCADE"), nullable=False)
    urgency_level = Column(Enum("routine", "urgent", "critical_er"), nullable=False, server_default=text("'routine'"))
    sort_order = Column(Integer, nullable=False, server_default=text("1"))


class VitalReferenceRange(Base):
    __tablename__ = "vital_reference_ranges"

    vital_code = Column(String(50), primary_key=True)
    display_name = Column(String(100), nullable=False)
    unit = Column(String(30), nullable=False)
    min_normal = Column(Numeric(6, 2), nullable=False)
    max_normal = Column(Numeric(6, 2), nullable=False)
    critical_low = Column(Numeric(6, 2), nullable=False)
    critical_high = Column(Numeric(6, 2), nullable=False)
    auto_suggest_service_id = Column(String(255), ForeignKey("service_pricing.id", ondelete="SET NULL"), nullable=True)


# ---------------------------------------------------------------------------
# 4. Patients, Addresses, Providers & Credentials
# ---------------------------------------------------------------------------


class UserAddress(Base):
    __tablename__ = "user_addresses"

    id = Column(String(255), primary_key=True)
    user_id = Column(String(255), ForeignKey("users.uid", ondelete="CASCADE"), nullable=False)
    geofence_zone_id = Column(String(100), ForeignKey("service_zones.id", ondelete="SET NULL"), nullable=True)
    label = Column(String(50), nullable=False, server_default=text("'HOME'"))
    full_address = Column(Text, nullable=False)
    landmark = Column(String(255), nullable=True)
    latitude = Column(Numeric(10, 7), nullable=True)
    longitude = Column(Numeric(10, 7), nullable=True)
    lift_availability = Column(String(100), nullable=True)
    is_default = Column(Boolean, nullable=False, server_default=text("0"))
    is_primary = Column(Boolean, nullable=False, server_default=text("0"))
    created_at = Column(DateTime, nullable=True, server_default=func.now())

    user = relationship("User", back_populates="saved_addresses")


class Patient(Base):
    __tablename__ = "patients"

    id = Column(String(255), primary_key=True)
    user_id = Column(String(255), ForeignKey("users.uid", ondelete="CASCADE"), nullable=False)
    relationship_to_user = Column(
        Enum("self", "father", "mother", "parent", "spouse", "child", "sibling", "other"),
        nullable=False,
        server_default=text("'self'"),
    )
    patient_full_name = Column(String(255), nullable=False)
    avatar = Column(LONGTEXT, nullable=True)
    gender = Column(String(50), nullable=True)
    date_of_birth = Column(Date, nullable=True)
    blood_group = Column(String(20), nullable=True)
    emergency_contact_name = Column(String(255), nullable=True)
    emergency_contact_relationship = Column(String(100), nullable=True)
    emergency_contact_phone = Column(String(100), nullable=True)
    mobility_status = Column(String(100), nullable=True)
    recently_discharged = Column(String(100), nullable=True)
    medical_notes = Column(Text, nullable=True)
    insurance_provider = Column(String(255), nullable=True)
    insurance_policy_number = Column(String(100), nullable=True)
    is_primary_profile = Column(Boolean, nullable=False, server_default=text("1"))
    created_at = Column(DateTime, nullable=True, server_default=func.now())

    user = relationship("User", back_populates="patient_profiles")
    allergies = relationship("PatientAllergy", back_populates="patient", cascade="all, delete-orphan")


class PatientAllergy(Base):
    __tablename__ = "patient_allergies"
    __table_args__ = (UniqueConstraint("patient_id", "allergen", name="uk_patient_allergen"),)

    id = Column(Integer, primary_key=True, autoincrement=True)
    patient_id = Column(String(255), ForeignKey("patients.id", ondelete="CASCADE"), nullable=False)
    allergen = Column(String(255), nullable=False)

    patient = relationship("Patient", back_populates="allergies")


class Provider(Base):
    __tablename__ = "providers"

    id = Column(String(255), primary_key=True)
    user_id = Column(String(255), ForeignKey("users.uid", ondelete="CASCADE"), unique=True, nullable=False)
    title = Column(String(255), nullable=False)
    avatar = Column(LONGTEXT, nullable=True)
    experience_years = Column(Integer, nullable=True, server_default=text("1"))
    distance_km = Column(Numeric(5, 2), nullable=True, server_default=text("2.00"))
    eta_minutes = Column(Integer, nullable=True, server_default=text("20"))
    is_available = Column(Boolean, nullable=True, server_default=text("1"))
    current_location_name = Column(String(255), nullable=True, server_default=text("'Metro District'"))
    hourly_rate = Column(Integer, nullable=True, server_default=text("50"))
    bio = Column(Text, nullable=True)
    date_of_birth = Column(Date, nullable=True)
    average_rating = Column(Numeric(3, 2), nullable=True)
    total_reviews = Column(Integer, nullable=False, server_default=text("0"))
    verification_status = Column(
        Enum("unverified", "pending_review", "under_review", "approved", "rejected", "suspended"),
        nullable=False,
        server_default=text("'pending_review'"),
    )
    verified_by = Column(String(255), ForeignKey("users.uid", ondelete="SET NULL"), nullable=True)
    verified_at = Column(DateTime, nullable=True)
    rejection_reason = Column(Text, nullable=True)
    license_expires_at = Column(Date, nullable=True)
    commission_rate_pct = Column(Numeric(5, 2), nullable=False, server_default=text("15.00"))
    cash_credit_limit_paise = Column(BigInteger, nullable=False, server_default=text("500000"))
    created_at = Column(DateTime, nullable=True, server_default=func.now())

    user = relationship("User", back_populates="provider_record", foreign_keys=[user_id])
    badges = relationship("ProviderBadge", back_populates="provider", cascade="all, delete-orphan")
    documents = relationship("ProviderDocument", back_populates="provider", cascade="all, delete-orphan")
    bank_account = relationship("ProviderBankAccount", back_populates="provider", uselist=False, cascade="all, delete-orphan")
    verification_logs = relationship("ProviderVerificationLog", back_populates="provider", cascade="all, delete-orphan")
    skills = relationship("ProviderSkill", back_populates="provider", cascade="all, delete-orphan")
    schedules = relationship("ProviderSchedule", back_populates="provider", cascade="all, delete-orphan")
    live_location = relationship("ProviderLiveLocation", back_populates="provider", uselist=False, cascade="all, delete-orphan")


class ProviderProfile(Base):
    __tablename__ = "provider_profiles"

    id = Column(String(64), primary_key=True)
    user_id = Column(String(64), nullable=False)
    profession = Column(String(64), nullable=True, server_default=text("'nurse'"))
    licence_number = Column(String(64), nullable=True)
    issuing_body = Column(String(120), nullable=True)
    qualifications = Column(Text, nullable=True)
    years_of_experience = Column(Integer, nullable=True, server_default=text("2"))
    credential_doc_url = Column(Text, nullable=True)
    created_at = Column(TIMESTAMP, nullable=True, server_default=func.now())


class ProviderBadge(Base):
    __tablename__ = "provider_badges"
    __table_args__ = (UniqueConstraint("provider_id", "badge_name", name="uk_provider_badge"),)

    id = Column(Integer, primary_key=True, autoincrement=True)
    provider_id = Column(String(255), ForeignKey("providers.id", ondelete="CASCADE"), nullable=False)
    badge_name = Column(String(255), nullable=False)

    provider = relationship("Provider", back_populates="badges")


class ProviderDocument(Base):
    __tablename__ = "provider_documents"

    id = Column(String(255), primary_key=True)
    provider_id = Column(String(255), ForeignKey("providers.id", ondelete="CASCADE"), nullable=True)
    patient_id = Column(String(255), ForeignKey("patients.id", ondelete="CASCADE"), nullable=True)
    doc_type = Column(String(100), nullable=False)
    file_name = Column(String(255), nullable=False)
    uploaded_at = Column(DateTime, nullable=False, server_default=func.now())
    status = Column(String(50), nullable=False, server_default=text("'pending_review'"))
    rejection_reason = Column(Text, nullable=True)
    expiry_date = Column(Date, nullable=True)
    document_expiry_date = Column(Date, nullable=True)
    reviewed_by = Column(String(255), ForeignKey("users.uid", ondelete="SET NULL"), nullable=True)
    reviewed_at = Column(DateTime, nullable=True)
    review_notes = Column(Text, nullable=True)
    created_at = Column(DateTime, nullable=True, server_default=func.now())

    provider = relationship("Provider", back_populates="documents")


class ProviderBankAccount(Base):
    __tablename__ = "provider_bank_accounts"

    id = Column(String(255), primary_key=True)
    provider_id = Column(String(255), ForeignKey("providers.id", ondelete="CASCADE"), unique=True, nullable=False)
    account_holder_name = Column(String(255), nullable=False)
    account_number_masked = Column(String(64), nullable=False)
    account_number_encrypted = Column(Text, nullable=True)
    ifsc_code = Column(String(32), nullable=False)
    upi_id = Column(String(120), nullable=True)
    pan_number = Column(String(32), nullable=False)
    penny_drop_status = Column(Enum("pending", "verified", "failed"), nullable=False, server_default=text("'pending'"))
    verified_by = Column(String(255), ForeignKey("users.uid", ondelete="SET NULL"), nullable=True)
    verified_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, nullable=False, server_default=func.now())

    provider = relationship("Provider", back_populates="bank_account")


class ProviderVerificationLog(Base):
    __tablename__ = "provider_verification_logs"

    id = Column(String(255), primary_key=True)
    provider_id = Column(String(255), ForeignKey("providers.id", ondelete="CASCADE"), nullable=False)
    document_id = Column(String(255), ForeignKey("provider_documents.id", ondelete="SET NULL"), nullable=True)
    previous_status = Column(String(64), nullable=True)
    new_status = Column(String(64), nullable=False)
    actor_user_id = Column(String(255), ForeignKey("users.uid", ondelete="SET NULL"), nullable=True)
    notes = Column(Text, nullable=True)
    created_at = Column(DateTime, nullable=False, server_default=func.now())

    provider = relationship("Provider", back_populates="verification_logs")


class ProviderSkill(Base):
    __tablename__ = "provider_skills"

    provider_id = Column(String(255), ForeignKey("providers.id", ondelete="CASCADE"), primary_key=True)
    skill_id = Column(String(100), ForeignKey("clinical_skills.id", ondelete="CASCADE"), primary_key=True)
    proficiency_level = Column(Enum("junior", "experienced", "specialist"), nullable=False, server_default=text("'experienced'"))
    is_verified = Column(Boolean, nullable=False, server_default=text("0"))
    verified_at = Column(DateTime, nullable=True)

    provider = relationship("Provider", back_populates="skills")


class ProviderSchedule(Base):
    __tablename__ = "provider_schedules"

    id = Column(String(255), primary_key=True)
    provider_id = Column(String(255), ForeignKey("providers.id", ondelete="CASCADE"), nullable=False)
    day_of_week = Column(Integer, nullable=False)
    start_time = Column(Time, nullable=False)
    end_time = Column(Time, nullable=False)
    is_active = Column(Boolean, nullable=False, server_default=text("1"))
    created_at = Column(DateTime, nullable=True, server_default=func.now())

    provider = relationship("Provider", back_populates="schedules")


class ProviderKitInventory(Base):
    __tablename__ = "provider_kit_inventory"

    provider_id = Column(String(255), ForeignKey("providers.id", ondelete="CASCADE"), primary_key=True)
    consumable_id = Column(String(100), ForeignKey("consumable_catalog.id", ondelete="CASCADE"), primary_key=True)
    quantity_in_hand = Column(Integer, nullable=False, server_default=text("0"))
    batch_number = Column(String(100), nullable=True)
    expiry_date = Column(Date, nullable=True)
    last_restocked_at = Column(DateTime, nullable=True, server_default=func.now())


# ---------------------------------------------------------------------------
# 5. Cart, Bookings, Dispatch & Operational Visit Lifecycle
# ---------------------------------------------------------------------------


class CartItem(Base):
    __tablename__ = "cart_items"
    __table_args__ = (UniqueConstraint("user_id", "service_id", name="uk_cart_user_service"),)

    id = Column(String(255), primary_key=True)
    user_id = Column(String(255), ForeignKey("users.uid", ondelete="CASCADE"), nullable=False)
    service_id = Column(String(255), ForeignKey("service_pricing.id", ondelete="CASCADE"), nullable=False)
    quantity = Column(Integer, nullable=False, server_default=text("1"))
    created_at = Column(DateTime, nullable=True, server_default=func.now())

    user = relationship("User", back_populates="cart_items")


class Booking(Base):
    __tablename__ = "bookings"

    id = Column(String(255), primary_key=True)
    patient_id = Column(String(255), ForeignKey("patients.id", ondelete="SET NULL"), nullable=True)
    provider_id = Column(String(255), ForeignKey("providers.id", ondelete="SET NULL"), nullable=True)
    address_id = Column(String(255), ForeignKey("user_addresses.id", ondelete="SET NULL"), nullable=True)
    scheduled_date = Column(Date, nullable=False)
    time_slot = Column(String(100), nullable=False)
    status = Column(String(50), nullable=False, server_default=text("'confirmed'"))
    platform_fee = Column(Integer, nullable=False, server_default=text("5"))
    discount = Column(Integer, nullable=False, server_default=text("0"))
    payment_method = Column(String(50), nullable=False, server_default=text("'card'"))
    payment_status = Column(String(50), nullable=False, server_default=text("'paid'"))
    medical_notes = Column(Text, nullable=True)
    intake_intent = Column(String(255), nullable=True)
    care_duration = Column(String(100), nullable=True)
    start_service_otp = Column(String(20), nullable=True)
    complete_service_otp = Column(String(20), nullable=True)
    service_started_at = Column(DateTime, nullable=True)
    service_ended_at = Column(DateTime, nullable=True)
    is_completed_by_provider = Column(Boolean, nullable=True, server_default=text("0"))
    completed_by_provider_at = Column(DateTime, nullable=True)
    is_completed_by_patient = Column(Boolean, nullable=True, server_default=text("0"))
    completed_by_patient_at = Column(DateTime, nullable=True)
    current_eta_minutes = Column(Integer, nullable=True, server_default=text("18"))
    created_at = Column(DateTime, nullable=True, server_default=func.now())
    booking_items = Column(LONGTEXT, nullable=True)
    assignment_mode = Column(Enum("AUTO", "MANUAL"), nullable=False, server_default=text("'AUTO'"))
    total_amount = Column(Integer, nullable=True, server_default=text("0"))
    patient_name = Column(String(255), nullable=True)
    patient_phone = Column(String(50), nullable=True)
    delivery_address = Column(Text, nullable=True)
    provider_name = Column(String(255), nullable=True)
    service_name = Column(String(255), nullable=True)
    subtotal = Column(Integer, nullable=True, server_default=text("0"))
    cancelled_by = Column(String(50), nullable=True)
    cancelled_at = Column(DateTime, nullable=True)
    cancel_reason = Column(Text, nullable=True)
    request_expires_at = Column(DateTime, nullable=True)


class ProviderLiveLocation(Base):
    __tablename__ = "provider_live_locations"

    provider_id = Column(String(255), ForeignKey("providers.id", ondelete="CASCADE"), primary_key=True)
    latitude = Column(Numeric(10, 7), nullable=False)
    longitude = Column(Numeric(10, 7), nullable=False)
    heading_degrees = Column(Numeric(5, 2), nullable=True)
    speed_kmh = Column(Numeric(5, 2), nullable=True)
    battery_level = Column(Integer, nullable=True)
    duty_status = Column(Enum("offline", "online_idle", "dispatched", "in_service"), nullable=False, server_default=text("'offline'"))
    active_booking_id = Column(String(255), ForeignKey("bookings.id", ondelete="SET NULL"), nullable=True)
    last_ping_at = Column(DateTime, nullable=False, server_default=func.now(), onupdate=func.now())

    provider = relationship("Provider", back_populates="live_location")


class BookingItem(Base):
    __tablename__ = "booking_items"

    id = Column(Integer, primary_key=True, autoincrement=True)
    booking_id = Column(String(255), ForeignKey("bookings.id", ondelete="CASCADE"), nullable=False)
    service_id = Column(String(255), ForeignKey("service_pricing.id"), nullable=False)
    item_type = Column(Enum("primary", "addon"), nullable=False, server_default=text("'primary'"))
    quantity = Column(Integer, nullable=False, server_default=text("1"))
    unit_price = Column(Integer, nullable=False)
    status = Column(String(50), nullable=False, server_default=text("'Pending'"))


class BookingOtpLog(Base):
    __tablename__ = "booking_otp_logs"

    id = Column(Integer, primary_key=True, autoincrement=True)
    booking_id = Column(String(255), ForeignKey("bookings.id", ondelete="CASCADE"), nullable=False)
    otp_purpose = Column(Enum("provider_arrival", "start_service", "complete_service", "specimen_handover"), nullable=False)
    otp_code = Column(String(10), nullable=False)
    is_verified = Column(Boolean, nullable=False, server_default=text("0"))
    failed_attempts = Column(Integer, nullable=False, server_default=text("0"))
    expires_at = Column(DateTime, nullable=False)
    verified_at = Column(DateTime, nullable=True)
    verified_lat = Column(Numeric(10, 7), nullable=True)
    verified_lng = Column(Numeric(10, 7), nullable=True)
    created_at = Column(DateTime, nullable=False, server_default=func.now())


class BookingRequest(Base):
    __tablename__ = "booking_requests"

    id = Column(String(255), primary_key=True)
    booking_id = Column(String(255), ForeignKey("bookings.id", ondelete="CASCADE"), nullable=False)
    provider_id = Column(String(255), ForeignKey("providers.id", ondelete="CASCADE"), nullable=False)
    status = Column(Enum("PENDING", "ACCEPTED", "REJECTED", "EXPIRED"), nullable=False, server_default=text("'PENDING'"))
    requested_at = Column(DateTime, nullable=False, server_default=func.now())
    responded_at = Column(DateTime, nullable=True)
    expires_at = Column(DateTime, nullable=False)


class VisitDispatchAttempt(Base):
    __tablename__ = "visit_dispatch_attempts"

    id = Column(String(255), primary_key=True)
    visit_id = Column(String(255), nullable=False)
    provider_id = Column(String(255), nullable=False)
    attempt_number = Column(Integer, nullable=False, server_default=text("1"))
    pass_number = Column(Integer, nullable=False, server_default=text("1"))
    outcome = Column(Enum("pending", "accepted", "declined", "timed_out"), nullable=False, server_default=text("'pending'"))
    requested_at = Column(DateTime, nullable=False)
    expires_at = Column(DateTime, nullable=False)
    responded_at = Column(DateTime, nullable=True)


class DispatchLog(Base):
    __tablename__ = "dispatch_logs"

    id = Column(Integer, primary_key=True, autoincrement=True)
    booking_id = Column(String(255), ForeignKey("bookings.id", ondelete="CASCADE"), nullable=False)
    provider_id = Column(String(255), ForeignKey("providers.id", ondelete="CASCADE"), nullable=False)
    wave_number = Column(Integer, nullable=False, server_default=text("1"))
    distance_at_ping_km = Column(Numeric(5, 2), nullable=False)
    estimated_eta_mins = Column(Integer, nullable=False)
    offered_payout_amount = Column(Integer, nullable=False)
    status = Column(Enum("pinged", "accepted", "declined", "timed_out", "cancelled"), nullable=False, server_default=text("'pinged'"))
    rejection_reason = Column(String(255), nullable=True)
    pinged_at = Column(DateTime, nullable=False, server_default=func.now())
    responded_at = Column(DateTime, nullable=True)


class BookingStatusHistory(Base):
    __tablename__ = "booking_status_history"

    id = Column(Integer, primary_key=True, autoincrement=True)
    booking_id = Column(String(255), ForeignKey("bookings.id", ondelete="CASCADE"), nullable=False)
    from_status = Column(String(50), nullable=True)
    to_status = Column(String(50), nullable=False)
    changed_by_user_id = Column(String(255), ForeignKey("users.uid", ondelete="SET NULL"), nullable=True)
    changed_by_role = Column(Enum("patient", "provider", "system", "admin"), nullable=False, server_default=text("'system'"))
    latitude = Column(Numeric(10, 7), nullable=True)
    longitude = Column(Numeric(10, 7), nullable=True)
    reason_notes = Column(Text, nullable=True)
    created_at = Column(DateTime, nullable=False, server_default=func.now())


class BookingChecklistItem(Base):
    __tablename__ = "booking_checklist_items"

    id = Column(Integer, primary_key=True, autoincrement=True)
    booking_id = Column(String(255), ForeignKey("bookings.id", ondelete="CASCADE"), nullable=False)
    step_name = Column(String(255), nullable=False)
    is_completed = Column(Boolean, nullable=False, server_default=text("0"))
    completed_at = Column(DateTime, nullable=True)


# ---------------------------------------------------------------------------
# 6. Clinical Records, Diagnostics, Consents, Emergency & Communications
# ---------------------------------------------------------------------------


class PatientVitalsHistory(Base):
    __tablename__ = "patient_vitals_history"

    id = Column(String(255), primary_key=True)
    patient_id = Column(String(255), ForeignKey("patients.id", ondelete="CASCADE"), nullable=False)
    booking_id = Column(String(255), ForeignKey("bookings.id", ondelete="SET NULL"), nullable=True)
    blood_pressure_sys = Column(Integer, nullable=True)
    blood_pressure_dia = Column(Integer, nullable=True)
    heart_rate = Column(Integer, nullable=True)
    temperature_c = Column(Numeric(4, 1), nullable=True)
    spo2 = Column(Integer, nullable=True)
    glucose_mg_dl = Column(Integer, nullable=True)
    notes = Column(Text, nullable=True)
    recorded_at = Column(DateTime, nullable=True, server_default=func.now())


class Prescription(Base):
    __tablename__ = "prescriptions"

    id = Column(String(255), primary_key=True)
    booking_id = Column(String(255), ForeignKey("bookings.id", ondelete="SET NULL"), nullable=True)
    patient_id = Column(String(255), ForeignKey("patients.id", ondelete="CASCADE"), nullable=False)
    provider_id = Column(String(255), ForeignKey("providers.id", ondelete="SET NULL"), nullable=True)
    medication_name = Column(String(255), nullable=False)
    dosage = Column(String(100), nullable=False)
    frequency = Column(String(100), nullable=False)
    instructions = Column(Text, nullable=True)
    file_url = Column(String(500), nullable=True)
    file_name = Column(String(255), nullable=True)
    duration_days = Column(Integer, nullable=True, server_default=text("7"))
    issued_at = Column(DateTime, nullable=True, server_default=func.now())


class PatientConsent(Base):
    __tablename__ = "patient_consents"

    id = Column(String(255), primary_key=True)
    booking_id = Column(String(255), ForeignKey("bookings.id", ondelete="CASCADE"), unique=True, nullable=False)
    patient_id = Column(String(255), ForeignKey("patients.id", ondelete="CASCADE"), nullable=False)
    consent_version = Column(String(50), nullable=False, server_default=text("'v1.0-2026'"))
    consent_text_snapshot = Column(Text, nullable=False)
    signed_by_name = Column(String(255), nullable=False)
    signer_relationship = Column(String(100), nullable=False, server_default=text("'Self'"))
    signature_image_url = Column(Text, nullable=True)
    signer_ip_address = Column(String(100), nullable=True)
    signed_at = Column(DateTime, nullable=False, server_default=func.now())


class Review(Base):
    __tablename__ = "reviews"

    id = Column(String(255), primary_key=True)
    booking_id = Column(String(255), ForeignKey("bookings.id", ondelete="CASCADE"), unique=True, nullable=False)
    rating = Column(Integer, nullable=False)
    comment = Column(Text, nullable=True)
    created_at = Column(DateTime, nullable=True, server_default=func.now())


class AppFeedback(Base):
    __tablename__ = "app_feedback"
    __table_args__ = (UniqueConstraint("user_id", "user_role", name="uk_app_feedback_user_role"),)

    id = Column(String(255), primary_key=True)
    user_id = Column(String(255), ForeignKey("users.uid", ondelete="CASCADE"), nullable=False)
    user_role = Column(Enum("patient", "provider"), nullable=False)
    rating = Column(Integer, nullable=False)
    category = Column(String(50), nullable=False)
    comment = Column(Text, nullable=True)
    app_version = Column(String(32), nullable=True)
    created_at = Column(TIMESTAMP, nullable=False, server_default=func.now())
    updated_at = Column(TIMESTAMP, nullable=True, server_default=func.now(), onupdate=func.now())


class VisitReview(Base):
    __tablename__ = "visit_reviews"

    id = Column(String(255), primary_key=True)
    booking_id = Column(String(255), ForeignKey("bookings.id", ondelete="CASCADE"), unique=True, nullable=False)
    patient_id = Column(String(255), ForeignKey("patients.id", ondelete="CASCADE"), nullable=False)
    provider_id = Column(String(255), ForeignKey("providers.id", ondelete="CASCADE"), nullable=False)
    rating = Column(Integer, nullable=False)
    tags = Column(Text, nullable=True)
    review_text = Column(Text, nullable=True)
    created_at = Column(TIMESTAMP, nullable=False, server_default=func.now())


class CareMessage(Base):
    __tablename__ = "care_messages"

    id = Column(String(255), primary_key=True)
    booking_id = Column(String(255), ForeignKey("bookings.id", ondelete="CASCADE"), nullable=True)
    sender_id = Column(String(255), ForeignKey("users.uid", ondelete="CASCADE"), nullable=False)
    receiver_id = Column(String(255), ForeignKey("users.uid", ondelete="CASCADE"), nullable=False)
    message = Column(Text, nullable=False)
    is_read = Column(Boolean, nullable=False, server_default=text("0"))
    created_at = Column(DateTime, nullable=True, server_default=func.now())


class Notification(Base):
    __tablename__ = "notifications"

    id = Column(String(255), primary_key=True)
    user_id = Column(String(255), ForeignKey("users.uid", ondelete="CASCADE"), nullable=False)
    title = Column(String(255), nullable=False)
    body = Column(Text, nullable=False)
    type = Column(String(50), nullable=False, server_default=text("'general'"))
    is_read = Column(Boolean, nullable=False, server_default=text("0"))
    created_at = Column(DateTime, nullable=True, server_default=func.now())

    user = relationship("User", back_populates="notifications")


class AmbulanceDispatch(Base):
    __tablename__ = "ambulance_dispatches"

    id = Column(String(255), primary_key=True)
    booking_id = Column(String(255), ForeignKey("bookings.id", ondelete="CASCADE"), unique=True, nullable=False)
    destination_hospital_id = Column(String(100), ForeignKey("partner_hospitals.id", ondelete="SET NULL"), nullable=True)
    ambulance_type = Column(Enum("BLS", "ACLS", "Neonatal", "Patient_Transport"), nullable=False, server_default=text("'ACLS'"))
    vehicle_registration_no = Column(String(50), nullable=False)
    driver_name = Column(String(255), nullable=False)
    driver_phone = Column(String(100), nullable=False)
    paramedic_name = Column(String(255), nullable=True)
    er_pre_alert_sent = Column(Boolean, nullable=False, server_default=text("0"))
    er_handover_completed_at = Column(DateTime, nullable=True)
    er_receiving_doctor_name = Column(String(255), nullable=True)


class TeleconsultSession(Base):
    __tablename__ = "teleconsult_sessions"

    id = Column(String(255), primary_key=True)
    booking_id = Column(String(255), ForeignKey("bookings.id", ondelete="CASCADE"), nullable=False)
    escalated_by_provider_id = Column(String(255), ForeignKey("providers.id", ondelete="SET NULL"), nullable=True)
    supervising_doctor_id = Column(String(255), ForeignKey("providers.id"), nullable=False)
    room_provider = Column(Enum("agora", "twilio", "daily_co", "webrtc"), nullable=False, server_default=text("'agora'"))
    channel_name = Column(String(255), nullable=False)
    recording_url = Column(Text, nullable=True)
    clinical_directives = Column(Text, nullable=True)
    started_at = Column(DateTime, nullable=True)
    ended_at = Column(DateTime, nullable=True)
    status = Column(Enum("waiting_for_doctor", "live", "completed", "dropped"), nullable=False, server_default=text("'waiting_for_doctor'"))


class LabSample(Base):
    __tablename__ = "lab_samples"

    id = Column(String(255), primary_key=True)
    booking_id = Column(String(255), ForeignKey("bookings.id", ondelete="CASCADE"), nullable=False)
    patient_id = Column(String(255), ForeignKey("patients.id", ondelete="CASCADE"), nullable=False)
    collected_by_provider_id = Column(String(255), ForeignKey("providers.id"), nullable=False)
    partner_lab_id = Column(String(100), ForeignKey("partner_labs.id"), nullable=False)
    barcode_uid = Column(String(100), unique=True, nullable=False)
    sample_type = Column(Enum("blood_edta", "blood_serum", "urine", "nasal_swab", "stool", "biopsy"), nullable=False)
    collection_temp_c = Column(Numeric(4, 1), nullable=True)
    chain_status = Column(
        Enum("collected", "in_transit", "received_at_lab", "processing", "report_ready", "rejected_hemolyzed"),
        nullable=False,
        server_default=text("'collected'"),
    )
    collected_at = Column(DateTime, nullable=False, server_default=func.now())
    lab_received_at = Column(DateTime, nullable=True)
    lab_receiver_signature = Column(String(255), nullable=True)


class LabReport(Base):
    __tablename__ = "lab_reports"

    id = Column(String(255), primary_key=True)
    sample_id = Column(String(255), ForeignKey("lab_samples.id", ondelete="CASCADE"), nullable=False)
    patient_id = Column(String(255), ForeignKey("patients.id", ondelete="CASCADE"), nullable=False)
    test_name = Column(String(255), nullable=False)
    report_pdf_url = Column(Text, nullable=False)
    is_critical_abnormal = Column(Boolean, nullable=False, server_default=text("0"))
    doctor_remarks = Column(Text, nullable=True)
    published_at = Column(DateTime, nullable=False, server_default=func.now())


# ---------------------------------------------------------------------------
# 7. Payments, Payouts & Provider Earnings Ledger
# ---------------------------------------------------------------------------


class PaymentTransaction(Base):
    __tablename__ = "payment_transactions"

    id = Column(String(255), primary_key=True)
    booking_id = Column(String(255), ForeignKey("bookings.id", ondelete="CASCADE"), nullable=False)
    user_id = Column(String(255), ForeignKey("users.uid"), nullable=False)
    transaction_type = Column(Enum("initial_booking", "mid_visit_addon", "tip", "refund"), nullable=False, server_default=text("'initial_booking'"))
    gateway_name = Column(Enum("razorpay", "phonepe", "stripe", "cash_on_visit"), nullable=False, server_default=text("'razorpay'"))
    gateway_order_id = Column(String(255), nullable=True)
    gateway_payment_id = Column(String(255), nullable=True)
    payment_method = Column(Enum("upi", "card", "netbanking", "wallet", "cash"), nullable=False, server_default=text("'upi'"))
    amount_inr = Column(Numeric(10, 2), nullable=False)
    status = Column(Enum("initiated", "captured", "failed", "refunded"), nullable=False, server_default=text("'initiated'"))
    created_at = Column(DateTime, nullable=False, server_default=func.now())


class Payout(Base):
    __tablename__ = "payouts"

    id = Column(String(255), primary_key=True)
    provider_id = Column(String(255), ForeignKey("providers.id", ondelete="CASCADE"), nullable=False)
    amount = Column(Integer, nullable=False)
    status = Column(String(50), nullable=False, server_default=text("'completed'"))
    payout_method = Column(String(100), nullable=False, server_default=text("'direct_deposit'"))
    payout_date = Column(DateTime, nullable=True, server_default=func.now())
    transaction_ref = Column(String(255), nullable=True)


class ProviderEarningLedger(Base):
    __tablename__ = "provider_earning_ledger"
    __table_args__ = (UniqueConstraint("booking_id", "provider_id", name="uk_ledger_booking_prov"),)

    id = Column(Integer, primary_key=True, autoincrement=True)
    provider_id = Column(String(255), ForeignKey("providers.id", ondelete="CASCADE"), nullable=False)
    booking_id = Column(String(255), ForeignKey("bookings.id", ondelete="CASCADE"), nullable=False)
    payout_id = Column(String(255), ForeignKey("payouts.id", ondelete="SET NULL"), nullable=True)
    gross_service_amount = Column(Numeric(10, 2), nullable=False)
    platform_commission_pct = Column(Numeric(5, 2), nullable=False, server_default=text("20.00"))
    platform_commission_amount = Column(Numeric(10, 2), nullable=False)
    tds_deducted_amount = Column(Numeric(10, 2), nullable=False, server_default=text("0.00"))
    net_provider_earning = Column(Numeric(10, 2), nullable=False)
    settlement_status = Column(Enum("unsettled", "locked_in_payout", "settled", "clawed_back"), nullable=False, server_default=text("'unsettled'"))
    earned_at = Column(DateTime, nullable=False, server_default=func.now())
