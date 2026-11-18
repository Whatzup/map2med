from typing import List, Optional
from datetime import datetime
from pydantic import BaseModel, Field


class CategorySchema(BaseModel):
    id: str
    name: str
    slug: str
    icon: Optional[str] = "stethoscope"
    color_class: Optional[str] = "bg-emerald-50 text-emerald-700"
    description: Optional[str] = None

    class Config:
        from_attributes = True


class ServiceSchema(BaseModel):
    id: str
    title: str
    subtitle: Optional[str] = None
    price: float
    unit: str = "session"
    category_id: str
    image_type: str = "injection"
    duration: Optional[str] = "20 mins"
    description: Optional[str] = None
    is_popular: bool = False
    is_active: bool = True

    class Config:
        from_attributes = True


class SpecialistSchema(BaseModel):
    id: str
    name: str
    role: str = "Care Specialist • RN"
    rating: float = 4.8
    review_count: int = 136
    experience: str = "5+ years"
    phone: str
    avatar_url: Optional[str] = None
    vehicle: str = "Hero Electric Optima (Green)"
    plate_number: str = "HR-26-EM-4821"
    distance: str = "1.4 km away"
    eta_minutes: int = 18
    is_available: bool = True

    class Config:
        from_attributes = True


class BookingItemCreate(BaseModel):
    service_id: str
    quantity: int = Field(gt=0, default=1)


class BookingItemResponse(BaseModel):
    id: int
    service_id: str
    quantity: int
    unit_price: float
    subtotal: float
    service: Optional[ServiceSchema] = None

    class Config:
        from_attributes = True


class BookingCreate(BaseModel):
    patient_name: Optional[str] = "Patient User"
    patient_phone: Optional[str] = "+91 98712 34567"
    delivery_address: Optional[str] = "BIS DLF Phase 5, Gurugram"
    items: List[BookingItemCreate]


class BookingUpdateStatus(BaseModel):
    status: str
    notes: Optional[str] = None


class TrackingUpdateSchema(BaseModel):
    status: str
    eta_minutes: int
    latitude: float
    longitude: float
    speed_kmh: float
    notes: Optional[str] = None
    created_at: Optional[datetime] = None

    class Config:
        from_attributes = True


class BookingResponse(BaseModel):
    id: str
    booking_code: str
    patient_name: str
    patient_phone: str
    delivery_address: str
    status: str
    subtotal: float
    convenience_fee: float
    total_amount: float
    specialist: Optional[SpecialistSchema] = None
    items: List[BookingItemResponse] = []
    created_at: datetime
    updated_at: Optional[datetime] = None

    class Config:
        from_attributes = True


class APIResponse(BaseModel):
    success: bool
    message: str
    data: Optional[dict] = None
