import os
from typing import List, Optional
from fastapi import FastAPI, Depends, HTTPException, status
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.orm import Session

import models
import schemas
import crud
from database import engine, get_db

# Create database tables if they do not exist
models.Base.metadata.create_all(bind=engine)

app = FastAPI(
    title="Map2Medic API",
    description="Backend API for Map2Medic Patient Booking & Home Healthcare Delivery",
    version="1.0.0"
)

# Configure CORS
allowed_origins_str = os.getenv("ALLOWED_ORIGINS", "http://localhost:3000,http://localhost:5173,*")
allowed_origins = [origin.strip() for origin in allowed_origins_str.split(",")]

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins if "*" not in allowed_origins else ["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.on_event("startup")
def startup_event():
    """Seed default database records on server launch."""
    db = next(get_db())
    try:
        crud.seed_initial_data(db)
    finally:
        db.close()


@app.get("/api/v1/health")
def health_check():
    return {
        "status": "online",
        "service": "Map2Medic FastAPI Backend",
        "version": "1.0.0"
    }


@app.get("/api/v1/categories", response_model=List[schemas.CategorySchema])
def list_categories(db: Session = Depends(get_db)):
    return crud.get_categories(db)


@app.get("/api/v1/services", response_model=List[schemas.ServiceSchema])
def list_services(category_id: Optional[str] = None, db: Session = Depends(get_db)):
    return crud.get_services(db, category_id=category_id)


@app.get("/api/v1/services/{service_id}", response_model=schemas.ServiceSchema)
def get_service(service_id: str, db: Session = Depends(get_db)):
    service = crud.get_service_by_id(db, service_id)
    if not service:
        raise HTTPException(status_code=404, detail="Service not found")
    return service


@app.get("/api/v1/specialists", response_model=List[schemas.SpecialistSchema])
def list_specialists(db: Session = Depends(get_db)):
    return crud.get_specialists(db)


@app.get("/api/v1/specialists/{specialist_id}", response_model=schemas.SpecialistSchema)
def get_specialist(specialist_id: str, db: Session = Depends(get_db)):
    specialist = crud.get_specialist_by_id(db, specialist_id)
    if not specialist:
        raise HTTPException(status_code=404, detail="Specialist not found")
    return specialist


@app.post("/api/v1/bookings", response_model=schemas.BookingResponse, status_code=status.HTTP_201_CREATED)
def create_booking(booking_in: schemas.BookingCreate, db: Session = Depends(get_db)):
    if not booking_in.items:
        raise HTTPException(status_code=400, detail="Booking items list cannot be empty")
    return crud.create_booking(db, booking_in)


@app.get("/api/v1/bookings", response_model=List[schemas.BookingResponse])
def list_bookings(limit: int = 20, db: Session = Depends(get_db)):
    return crud.get_bookings(db, limit=limit)


@app.get("/api/v1/bookings/{booking_id}", response_model=schemas.BookingResponse)
def get_booking(booking_id: str, db: Session = Depends(get_db)):
    booking = crud.get_booking_by_id(db, booking_id)
    if not booking:
        raise HTTPException(status_code=404, detail="Booking not found")
    return booking


@app.put("/api/v1/bookings/{booking_id}/status", response_model=schemas.BookingResponse)
def update_booking_status(booking_id: str, payload: schemas.BookingUpdateStatus, db: Session = Depends(get_db)):
    updated_booking = crud.update_booking_status(db, booking_id, payload.status, payload.notes)
    if not updated_booking:
        raise HTTPException(status_code=404, detail="Booking not found")
    return updated_booking


@app.get("/api/v1/tracking/{booking_id}", response_model=schemas.TrackingUpdateSchema)
def get_live_tracking(booking_id: str, db: Session = Depends(get_db)):
    tracking = crud.get_latest_tracking(db, booking_id)
    if not tracking:
        booking = crud.get_booking_by_id(db, booking_id)
        if not booking:
            raise HTTPException(status_code=404, detail="Booking tracking not found")
        return schemas.TrackingUpdateSchema(
            status=booking.status,
            eta_minutes=18,
            latitude=28.4595,
            longitude=77.0266,
            speed_kmh=28.0,
            notes="Active tracking"
        )
    return tracking


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True)
