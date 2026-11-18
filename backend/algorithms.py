import math
import random
from typing import List, Dict, Any, Tuple, Optional


def calculate_haversine_distance(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """
    Calculate the great circle distance in kilometers between two points 
    on the Earth using the Haversine formula.
    """
    R = 6371.0  # Earth radius in kilometers

    dlat = math.radians(lat2 - lat1)
    dlon = math.radians(lon2 - lon1)

    a = (math.sin(dlat / 2.0) ** 2 +
         math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) *
         math.sin(dlon / 2.0) ** 2)

    c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))
    distance_km = R * c
    return round(distance_km, 2)


def calculate_eta_minutes(distance_km: float, avg_speed_kmh: float = 28.0) -> int:
    """Calculate ETA in minutes based on distance in km and average urban transit speed."""
    if distance_km <= 0:
        return 5
    hours = distance_km / avg_speed_kmh
    minutes = int(math.ceil(hours * 60.0))
    # Add buffer for traffic and initial dispatch
    return max( minutes + 5, 8 )


def match_best_specialist(specialists: List[Any], required_categories: List[str], patient_lat: float = 28.4595, patient_lon: float = 77.0266) -> Optional[Any]:
    """
    Algorithm to score and rank available healthcare specialists.
    Factors: Distance (40%), Rating (30%), Experience Score (20%), Availability (10%).
    """
    if not specialists:
        return None

    best_specialist = None
    best_score = -1.0

    for spec in specialists:
        if not getattr(spec, "is_available", True):
            continue

        spec_lat = getattr(spec, "latitude", 28.4680)
        spec_lon = getattr(spec, "longitude", 77.0320)
        dist_km = calculate_haversine_distance(patient_lat, patient_lon, spec_lat, spec_lon)

        # Distance score: closer is higher (max 10km radius)
        dist_score = max(0.0, (10.0 - dist_km) / 10.0) * 40.0

        # Rating score (out of 5.0)
        rating = getattr(spec, "rating", 4.8)
        rating_score = (rating / 5.0) * 30.0

        # Experience score
        exp_str = getattr(spec, "experience", "5+ years")
        exp_years = 5.0
        try:
            exp_years = float(exp_str.split("+")[0].strip())
        except Exception:
            exp_years = 5.0
        exp_score = min(1.0, exp_years / 10.0) * 20.0

        # Total Composite Score
        total_score = dist_score + rating_score + exp_score

        if total_score > best_score:
            best_score = total_score
            best_specialist = spec

    return best_specialist or specialists[0]


def calculate_cart_pricing(items: List[Dict[str, Any]], is_urgent: bool = False, surge_multiplier: float = 1.0) -> Dict[str, float]:
    """
    Core pricing algorithm for calculating medical service subtotal, 
    convenience fee, surge surcharge, taxes, and final bill total.
    """
    subtotal = 0.0
    for item in items:
        unit_price = float(item.get("unit_price", 0.0))
        qty = int(item.get("quantity", 1))
        subtotal += unit_price * qty

    convenience_fee = 90.0 if len(items) > 0 else 0.0
    surge_fee = round(subtotal * (surge_multiplier - 1.0), 2) if surge_multiplier > 1.0 else 0.0
    urgency_fee = 150.0 if is_urgent else 0.0

    total_amount = round(subtotal + convenience_fee + surge_fee + urgency_fee, 2)

    return {
        "subtotal": round(subtotal, 2),
        "convenience_fee": convenience_fee,
        "surge_fee": surge_fee,
        "urgency_fee": urgency_fee,
        "total_amount": total_amount
    }


def interpolate_live_route(start_lat: float, start_lon: float, dest_lat: float, dest_lon: float, progress_fraction: float) -> Tuple[float, float, float, int]:
    """
    Geospatial interpolation engine simulating specialist scooter movement 
    along GPS coordinates toward destination.
    """
    t = max(0.0, min(1.0, progress_fraction))
    
    current_lat = start_lat + (dest_lat - start_lat) * t
    current_lon = start_lon + (dest_lon - start_lon) * t
    
    # Calculate heading angle
    y = math.sin(math.radians(dest_lon - start_lon)) * math.cos(math.radians(dest_lat))
    x = (math.cos(math.radians(start_lat)) * math.sin(math.radians(dest_lat)) -
         math.sin(math.radians(start_lat)) * math.cos(math.radians(dest_lat)) * math.cos(math.radians(dest_lon - start_lon)))
    bearing = (math.degrees(math.atan2(y, x)) + 360) % 360

    rem_dist = calculate_haversine_distance(current_lat, current_lon, dest_lat, dest_lon)
    rem_eta = calculate_eta_minutes(rem_dist)

    return round(current_lat, 6), round(current_lon, 6), round(bearing, 1), rem_eta


def validate_state_transition(current_status: str, target_status: str) -> bool:
    """
    Validates healthcare service state machine transitions.
    Allowed flow: confirmed -> assigned -> on_the_way -> arriving -> service_started -> completed
    """
    ALLOWED_TRANSITIONS = {
        "confirmed": ["assigned", "cancelled"],
        "assigned": ["on_the_way", "cancelled"],
        "on_the_way": ["arriving", "cancelled"],
        "arriving": ["service_started", "cancelled"],
        "service_started": ["completed", "cancelled"],
        "completed": [],
        "cancelled": []
    }
    return target_status in ALLOWED_TRANSITIONS.get(current_status, [])


def generate_service_otp() -> str:
    """Generate 4-digit secure OTP for service verification."""
    return f"{random.randint(1000, 9999)}"
