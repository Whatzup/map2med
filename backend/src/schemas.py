from typing import List, Optional, Any, Dict
from datetime import datetime
from pydantic import BaseModel, Field


class CategorySchema(BaseModel):
    id: str
    name: str
    slug: Optional[str] = None
    icon: Optional[str] = "stethoscope"
    color_class: Optional[str] = "bg-emerald-50 text-emerald-700"
    description: Optional[str] = None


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


class BookingUpdateStatus(BaseModel):
    status: str
    notes: Optional[str] = None
    vitalsRecorded: Optional[Any] = None
    progressChecklist: Optional[Any] = None


class RequestProviderPayload(BaseModel):
    providerId: str


class RespondOfferPayload(BaseModel):
    action: str
    providerId: Optional[str] = None


class CancelBookingPayload(BaseModel):
    visit_id: Optional[str] = None
    bookingId: Optional[str] = None
    patient_id: Optional[str] = None
    patientId: Optional[str] = None
    reason: Optional[str] = None


class APIResponse(BaseModel):
    success: bool
    message: str
    data: Optional[Dict[str, Any]] = None
