from sqlalchemy import Column, Integer, String, Float, Boolean, DateTime, ForeignKey, Text
from sqlalchemy.orm import relationship
from sqlalchemy.sql import func
from database import Base


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, autoincrement=True)
    uid = Column(String(255), unique=True, index=True, nullable=False)
    email = Column(String(255), nullable=False)
    name = Column(String(255), nullable=True)
    phone = Column(String(100), nullable=True)
    role = Column(String(50), default="patient", nullable=False)
    address = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    logins = relationship("UserLogin", back_populates="user", cascade="all, delete-orphan")
    patient_profile = relationship("Patient", back_populates="user", uselist=False, cascade="all, delete-orphan")
    saved_addresses = relationship("UserAddress", back_populates="user", cascade="all, delete-orphan")


class UserLogin(Base):
    __tablename__ = "user_logins"

    id = Column(String(255), primary_key=True)
    user_id = Column(String(255), ForeignKey("users.uid"), nullable=False)
    email = Column(String(255), nullable=False)
    login_at = Column(DateTime(timezone=True), server_default=func.now())
    ip_address = Column(String(100), nullable=True)
    user_agent = Column(Text, nullable=True)
    status = Column(String(50), default="success", nullable=False)

    user = relationship("User", back_populates="logins")


class Patient(Base):
    __tablename__ = "patients"

    id = Column(String(255), primary_key=True)
    user_id = Column(String(255), ForeignKey("users.uid"), unique=True, nullable=False)
    name = Column(String(255), nullable=False)
    age = Column(Integer, default=35)
    gender = Column(String(50), nullable=True)
    phone = Column(String(100), nullable=True)
    address = Column(Text, nullable=True)
    blood_group = Column(String(20), nullable=True)
    allergies = Column(Text, nullable=True)
    medical_notes = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    user = relationship("User", back_populates="patient_profile")


class UserAddress(Base):
    __tablename__ = "user_addresses"

    id = Column(String(255), primary_key=True)
    user_id = Column(String(255), ForeignKey("users.uid"), nullable=False)
    label = Column(String(50), default="HOME", nullable=False)
    full_address = Column(Text, nullable=False)
    landmark = Column(String(255), nullable=True)
    is_default = Column(Boolean, default=False, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    user = relationship("User", back_populates="saved_addresses")


class Category(Base):
    __tablename__ = "categories"

    id = Column(String(50), primary_key=True, index=True)
    name = Column(String(100), nullable=False)
    slug = Column(String(100), unique=True, index=True, nullable=False)
    icon = Column(String(50), default="stethoscope")
    color_class = Column(String(100), default="bg-emerald-50 text-emerald-700")
    description = Column(Text, nullable=True)

    services = relationship("Service", back_populates="category")


class Service(Base):
    __tablename__ = "services"

    id = Column(String(50), primary_key=True, index=True)
    title = Column(String(150), nullable=False)
    subtitle = Column(String(200), nullable=True)
    price = Column(Float, nullable=False)
    unit = Column(String(50), default="session")
    category_id = Column(String(50), ForeignKey("categories.id"), nullable=False)
    image_type = Column(String(50), default="injection")
    duration = Column(String(50), default="20 mins")
    description = Column(Text, nullable=True)
    is_popular = Column(Boolean, default=False)
    is_active = Column(Boolean, default=True)

    category = relationship("Category", back_populates="services")
    booking_items = relationship("BookingItem", back_populates="service")


class Specialist(Base):
    __tablename__ = "specialists"

    id = Column(String(50), primary_key=True, index=True)
    user_id = Column(String(255), nullable=True)
    name = Column(String(100), nullable=False)
    role = Column(String(100), default="Care Specialist • RN")
    rating = Column(Float, default=4.8)
    review_count = Column(Integer, default=136)
    experience = Column(String(50), default="5+ years")
    phone = Column(String(30), nullable=False)
    avatar_url = Column(Text, nullable=True)
    vehicle = Column(String(100), default="Hero Electric Optima (Green)")
    plate_number = Column(String(50), default="HR-26-EM-4821")
    distance = Column(String(50), default="1.4 km away")
    eta_minutes = Column(Integer, default=18)
    latitude = Column(Float, default=28.4680)
    longitude = Column(Float, default=77.0320)
    is_available = Column(Boolean, default=True)

    bookings = relationship("Booking", back_populates="specialist")
    documents = relationship("ProviderDocument", back_populates="specialist", cascade="all, delete-orphan")
    reviews = relationship("Review", back_populates="specialist", cascade="all, delete-orphan")


class ProviderDocument(Base):
    __tablename__ = "provider_documents"

    id = Column(String(255), primary_key=True)
    provider_id = Column(String(50), ForeignKey("specialists.id"), nullable=False)
    document_type = Column(String(100), nullable=False)
    document_name = Column(String(255), nullable=False)
    status = Column(String(50), default="pending")
    rejection_reason = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    specialist = relationship("Specialist", back_populates="documents")


class Booking(Base):
    __tablename__ = "bookings"

    id = Column(String(50), primary_key=True, index=True)
    booking_code = Column(String(50), unique=True, index=True, nullable=False)
    patient_name = Column(String(100), nullable=False, default="Patient User")
    patient_phone = Column(String(30), nullable=False, default="+91 98712 34567")
    delivery_address = Column(String(255), nullable=False, default="BIS DLF Phase 5, Gurugram")
    status = Column(String(50), default="confirmed")
    subtotal = Column(Float, nullable=False)
    convenience_fee = Column(Float, default=90.0)
    total_amount = Column(Float, nullable=False)
    specialist_id = Column(String(50), ForeignKey("specialists.id"), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), onupdate=func.now(), server_default=func.now())

    specialist = relationship("Specialist", back_populates="bookings")
    items = relationship("BookingItem", back_populates="booking", cascade="all, delete-orphan")
    tracking_updates = relationship("TrackingUpdate", back_populates="booking", cascade="all, delete-orphan")
    messages = relationship("CareMessage", back_populates="booking", cascade="all, delete-orphan")


class BookingItem(Base):
    __tablename__ = "booking_items"

    id = Column(Integer, primary_key=True, autoincrement=True)
    booking_id = Column(String(50), ForeignKey("bookings.id"), nullable=False)
    service_id = Column(String(50), ForeignKey("services.id"), nullable=False)
    quantity = Column(Integer, default=1)
    unit_price = Column(Float, nullable=False)
    subtotal = Column(Float, nullable=False)

    booking = relationship("Booking", back_populates="items")
    service = relationship("Service", back_populates="booking_items")


class TrackingUpdate(Base):
    __tablename__ = "tracking_updates"

    id = Column(Integer, primary_key=True, autoincrement=True)
    booking_id = Column(String(50), ForeignKey("bookings.id"), nullable=False)
    status = Column(String(50), nullable=False)
    eta_minutes = Column(Integer, default=18)
    latitude = Column(Float, default=28.4595)
    longitude = Column(Float, default=77.0266)
    speed_kmh = Column(Float, default=28.0)
    notes = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    booking = relationship("Booking", back_populates="tracking_updates")


class Prescription(Base):
    __tablename__ = "prescriptions"

    id = Column(String(255), primary_key=True)
    patient_id = Column(String(255), nullable=False)
    medication_name = Column(String(255), nullable=False)
    dosage = Column(String(100), nullable=True)
    doctor_name = Column(String(255), nullable=True)
    file_url = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class VitalsRecord(Base):
    __tablename__ = "vitals_history"

    id = Column(Integer, primary_key=True, autoincrement=True)
    patient_id = Column(String(255), nullable=False)
    systolic = Column(Integer, default=120)
    diastolic = Column(Integer, default=80)
    heart_rate = Column(Integer, default=72)
    spo2 = Column(Integer, default=98)
    temperature_f = Column(Float, default=98.6)
    recorded_at = Column(DateTime(timezone=True), server_default=func.now())


class Review(Base):
    __tablename__ = "reviews"

    id = Column(String(255), primary_key=True)
    specialist_id = Column(String(50), ForeignKey("specialists.id"), nullable=False)
    patient_name = Column(String(255), default="Patient User")
    rating = Column(Float, default=5.0)
    comment = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    specialist = relationship("Specialist", back_populates="reviews")


class CareMessage(Base):
    __tablename__ = "care_messages"

    id = Column(String(255), primary_key=True)
    booking_id = Column(String(50), ForeignKey("bookings.id"), nullable=False)
    sender_role = Column(String(50), nullable=False)
    text = Column(Text, nullable=False)
    sent_at = Column(DateTime(timezone=True), server_default=func.now())

    booking = relationship("Booking", back_populates="messages")
