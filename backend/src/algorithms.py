import math
import random
from typing import List, Dict, Any, Tuple, Optional


def calculate_haversine_distance(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Calculate great circle distance in km between two WGS84 coordinates."""
    earth_radius_km = 6371.0
    dlat = math.radians(lat2 - lat1)
    dlon = math.radians(lon2 - lon1)
    a = (
        math.sin(dlat / 2.0) ** 2
        + math.cos(math.radians(lat1))
        * math.cos(math.radians(lat2))
        * math.sin(dlon / 2.0) ** 2
    )
    c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))
    return round(earth_radius_km * c, 1)


def calculate_eta_minutes(distance_km: float) -> int:
    """Calculate realistic urban dispatch ETA in minutes."""
    return max(5, round(distance_km * 5.0 + 3.0))


def calculate_cart_pricing(
    items: List[Dict[str, Any]], is_urgent: bool = False, surge_multiplier: float = 1.0
) -> Dict[str, float]:
    subtotal = 0.0
    for item in items:
        unit_price = float(item.get("unit_price", item.get("price", 0.0)))
        qty = int(item.get("quantity", 1))
        subtotal += unit_price * qty
    convenience_fee = 30.0 if len(items) > 0 else 0.0
    surge_fee = round(subtotal * (surge_multiplier - 1.0), 2) if surge_multiplier > 1.0 else 0.0
    urgency_fee = 150.0 if is_urgent else 0.0
    total_amount = round(subtotal + convenience_fee + surge_fee + urgency_fee, 2)
    return {
        "subtotal": round(subtotal, 2),
        "convenience_fee": convenience_fee,
        "surge_fee": surge_fee,
        "urgency_fee": urgency_fee,
        "total_amount": total_amount,
    }


def interpolate_live_route(
    start_lat: float,
    start_lon: float,
    dest_lat: float,
    dest_lon: float,
    progress_fraction: float,
) -> Tuple[float, float, float, int]:
    t = max(0.0, min(1.0, progress_fraction))
    current_lat = start_lat + (dest_lat - start_lat) * t
    current_lon = start_lon + (dest_lon - start_lon) * t
    y = math.sin(math.radians(dest_lon - start_lon)) * math.cos(math.radians(dest_lat))
    x = math.cos(math.radians(start_lat)) * math.sin(math.radians(dest_lat)) - math.sin(
        math.radians(start_lat)
    ) * math.cos(math.radians(dest_lat)) * math.cos(math.radians(dest_lon - start_lon))
    bearing = (math.degrees(math.atan2(y, x)) + 360) % 360
    rem_dist = calculate_haversine_distance(current_lat, current_lon, dest_lat, dest_lon)
    rem_eta = calculate_eta_minutes(rem_dist)
    return round(current_lat, 6), round(current_lon, 6), round(bearing, 1), rem_eta


def generate_service_otp() -> str:
    return f"{random.randint(1000, 9999)}"
