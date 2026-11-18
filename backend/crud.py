import uuid
from typing import List, Optional
from sqlalchemy.orm import Session
import models
import schemas
import algorithms


def seed_initial_data(db: Session):
    """Seed initial categories, services, and default care specialist if DB is empty."""
    # Seed Categories
    if db.query(models.Category).count() == 0:
        categories = [
            models.Category(id="injections", name="Injections", slug="injections", icon="syringe", color_class="bg-emerald-50 text-emerald-700", description="At-home injection administration"),
            models.Category(id="wound", name="Wound Care", slug="wound-care", icon="bandage", color_class="bg-amber-50 text-amber-700", description="Sterile wound dressing and care"),
            models.Category(id="vitals", name="Vitals", slug="vitals", icon="activity", color_class="bg-blue-50 text-blue-700", description="Blood pressure & vitals check"),
            models.Category(id="lab", name="Lab Tests", slug="lab-tests", icon="flask-conical", color_class="bg-cyan-50 text-cyan-700", description="At-home blood test & phlebotomy"),
            models.Category(id="physio", name="Physio", slug="physio", icon="stretching", color_class="bg-teal-50 text-teal-700", description="Physical therapy and rehabilitation"),
            models.Category(id="elder", name="Elder Care", slug="elder-care", icon="heart-handshake", color_class="bg-indigo-50 text-indigo-700", description="Elderly patient nursing care"),
        ]
        db.add_all(categories)
        db.commit()

    # Seed Services
    if db.query(models.Service).count() == 0:
        services = [
            models.Service(id="inj-1", title="Injection Administration", subtitle="Single Nurse Visit • At Home", price=89.0, unit="session", category_id="injections", image_type="injection", duration="20 mins", description="Sterile subcutaneous or intramuscular injection with disposable kit by verified registered nurse.", is_popular=True),
            models.Service(id="inj-2", title="IV Drip Setup", subtitle="Complete Saline / IV Infusion", price=122.0, unit="shot", category_id="injections", image_type="iv-drip", duration="45 mins", description="IV cannulation, fluid infusion setup, and continuous vitals monitoring during the session."),
            models.Service(id="inj-3", title="Vaccination", subtitle="Flu, Hepatitis, Tetanus & Routine", price=146.0, unit="dose", category_id="injections", image_type="vaccine", duration="25 mins", description="Cold-chain preserved vaccine administration with post-vaccination observation."),
            models.Service(id="inj-4", title="IM / IV Injection", subtitle="Antibiotics & Specialized Doses", price=122.0, unit="session", category_id="injections", image_type="im-injection", duration="30 mins", description="Physician-prescribed antibiotic or specialty drug administration with allergy screening."),
            models.Service(id="lab-blood", title="Lab Test (Blood)", subtitle="Basic Panel (12 Tests) / At Home", price=499.0, unit="test", category_id="lab", image_type="blood-test", duration="15 mins", description="Sterile vacutainer blood sample collection by certified phlebotomist."),
            models.Service(id="physio-sesh", title="Physio Session", subtitle="Home Visit / 45 Mins", price=399.0, unit="session", category_id="physio", image_type="physio", duration="45 mins", description="Personalized rehabilitation and mobility exercises with certified physiotherapist."),
        ]
        db.add_all(services)
        db.commit()

    # Seed Specialist
    if db.query(models.Specialist).count() == 0:
        specialist = models.Specialist(
            id="spec-1",
            name="Amit Kumar",
            role="Senior Care Specialist & RN",
            rating=4.8,
            review_count=136,
            experience="5+ years",
            phone="+91 98712 34567",
            avatar_url="https://images.unsplash.com/photo-1622253692010-333f2da6031d?w=300&auto=format&fit=crop&q=80",
            vehicle="Hero Electric Optima (Green)",
            plate_number="HR-26-EM-4821",
            distance="1.4 km away",
            eta_minutes=18,
            is_available=True
        )
        db.add(specialist)
        db.commit()


def get_categories(db: Session) -> List[models.Category]:
    return db.query(models.Category).all()


def get_services(db: Session, category_id: Optional[str] = None) -> List[models.Service]:
    query = db.query(models.Service).filter(models.Service.is_active == True)
    if category_id:
        query = query.filter(models.Service.category_id == category_id)
    return query.all()


def get_service_by_id(db: Session, service_id: str) -> Optional[models.Service]:
    return db.query(models.Service).filter(models.Service.id == service_id).first()


def get_specialists(db: Session) -> List[models.Specialist]:
    return db.query(models.Specialist).filter(models.Specialist.is_available == True).all()


def get_specialist_by_id(db: Session, specialist_id: str) -> Optional[models.Specialist]:
    return db.query(models.Specialist).filter(models.Specialist.id == specialist_id).first()


def create_booking(db: Session, booking_data: schemas.BookingCreate) -> models.Booking:
    # 1. Fetch available specialists & apply scoring matching algorithm
    specialists = get_specialists(db)
    required_categories = [item.service_id for item in booking_data.items]
    matched_specialist = algorithms.match_best_specialist(specialists, required_categories)
    specialist_id = matched_specialist.id if matched_specialist else None

    # 2. Gather service details & execute cart pricing algorithm in Python backend
    raw_items = []
    items_to_create = []

    for item in booking_data.items:
        service = get_service_by_id(db, item.service_id)
        if service:
            raw_items.append({
                "unit_price": service.price,
                "quantity": item.quantity
            })
            items_to_create.append({
                "service_id": service.id,
                "quantity": item.quantity,
                "unit_price": service.price,
                "subtotal": service.price * item.quantity
            })

    pricing = algorithms.calculate_cart_pricing(raw_items)

    booking_id = f"bk-{str(uuid.uuid4())[:8]}"
    booking_code = f"#TX-2058-{str(uuid.uuid4().int)[:4]}"

    db_booking = models.Booking(
        id=booking_id,
        booking_code=booking_code,
        patient_name=booking_data.patient_name or "Patient User",
        patient_phone=booking_data.patient_phone or "+91 98712 34567",
        delivery_address=booking_data.delivery_address or "BIS DLF Phase 5, Gurugram",
        status="confirmed",
        subtotal=pricing["subtotal"],
        convenience_fee=pricing["convenience_fee"],
        total_amount=pricing["total_amount"],
        specialist_id=specialist_id
    )
    db.add(db_booking)
    db.commit()
    db.refresh(db_booking)

    # 3. Create items
    for item_dict in items_to_create:
        db_item = models.BookingItem(
            booking_id=db_booking.id,
            service_id=item_dict["service_id"],
            quantity=item_dict["quantity"],
            unit_price=item_dict["unit_price"],
            subtotal=item_dict["subtotal"]
        )
        db.add(db_item)

    # 4. Create initial tracking record
    initial_tracking = models.TrackingUpdate(
        booking_id=db_booking.id,
        status="confirmed",
        eta_minutes=18,
        latitude=28.4595,
        longitude=77.0266,
        speed_kmh=0.0,
        notes="Booking confirmed and auto-assigned by Map2Medic Python Matching Engine"
    )
    db.add(initial_tracking)

    db.commit()
    db.refresh(db_booking)
    return db_booking


def get_booking_by_id(db: Session, booking_id: str) -> Optional[models.Booking]:
    return db.query(models.Booking).filter(models.Booking.id == booking_id).first()


def get_bookings(db: Session, limit: int = 20) -> List[models.Booking]:
    return db.query(models.Booking).order_by(models.Booking.created_at.desc()).limit(limit).all()


def update_booking_status(db: Session, booking_id: str, status: str, notes: Optional[str] = None, vitals: Optional[dict] = None) -> Optional[models.Booking]:
    booking = get_booking_by_id(db, booking_id)
    if not booking:
        return None

    # State machine transition check
    if not algorithms.validate_state_transition(booking.status, status):
        # Allow override for admin/demo state sync, but log note
        notes = f"(Direct transition) {notes or ''}"

    booking.status = status

    # Flip nurse availability back to True upon completion
    if status in ["completed", "cancelled"] and booking.specialist_id:
        specialist = get_specialist_by_id(db, booking.specialist_id)
        if specialist:
            specialist.is_available = True

    db.commit()

    # Calculate dynamic ETA
    eta = 18 if status in ["confirmed", "assigned", "on_the_way"] else 0
    tracking = models.TrackingUpdate(
        booking_id=booking.id,
        status=status,
        eta_minutes=eta,
        latitude=28.4595 + (0.002 if status == "on_the_way" else 0.0),
        longitude=77.0266 + (0.002 if status == "on_the_way" else 0.0),
        speed_kmh=28.0 if status == "on_the_way" else 0.0,
        notes=notes or f"Booking status updated to {status}"
    )
    db.add(tracking)
    db.commit()
    db.refresh(booking)
    return booking


def update_booking_item_status(db: Session, booking_id: str, item_id: str, status: str) -> Optional[models.BookingItem]:
    item = db.query(models.BookingItem).filter(models.BookingItem.booking_id == booking_id, models.BookingItem.id == item_id).first()
    if item:
        item.status = status
        db.commit()
        db.refresh(item)
    return item


def get_latest_tracking(db: Session, booking_id: str) -> Optional[models.TrackingUpdate]:
    return db.query(models.TrackingUpdate).filter(models.TrackingUpdate.booking_id == booking_id).order_by(models.TrackingUpdate.created_at.desc()).first()
