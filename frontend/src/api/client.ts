// Centralized API client for Map2Medic Frontend
const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api/v1';

export interface Category {
  id: string;
  name: string;
  slug: string;
  icon?: string;
  color_class?: string;
  description?: string;
}

export interface Service {
  id: string;
  title: string;
  subtitle?: string;
  price: number;
  unit: string;
  category_id: string;
  image_type: string;
  duration?: string;
  description?: string;
  is_popular?: boolean;
}

export interface Specialist {
  id: string;
  name: string;
  role: string;
  rating: number;
  review_count: number;
  experience: string;
  phone: string;
  avatar_url?: string;
  vehicle: string;
  plate_number: string;
  distance: string;
  eta_minutes: number;
  is_available: boolean;
}

export interface BookingItemPayload {
  service_id: string;
  quantity: number;
}

export interface BookingCreatePayload {
  patient_name?: string;
  patient_phone?: string;
  delivery_address?: string;
  items: BookingItemPayload[];
}

export interface BookingResponse {
  id: string;
  booking_code: string;
  patient_name: string;
  patient_phone: string;
  delivery_address: string;
  status: string;
  subtotal: number;
  convenience_fee: number;
  total_amount: number;
  specialist?: Specialist;
  items: Array<{
    id: number;
    service_id: string;
    quantity: number;
    unit_price: number;
    subtotal: number;
    service?: Service;
  }>;
  created_at: string;
}

export interface TrackingResponse {
  status: string;
  eta_minutes: number;
  latitude: number;
  longitude: number;
  speed_kmh: number;
  notes?: string;
}

async function fetchJson<T>(endpoint: string, options?: RequestInit): Promise<T> {
  const url = `${API_BASE_URL}${endpoint}`;
  try {
    const res = await fetch(url, {
      headers: {
        'Content-Type': 'application/json',
        ...(options?.headers || {})
      },
      ...options
    });

    if (!res.ok) {
      throw new Error(`API error ${res.status}: ${res.statusText}`);
    }

    return await res.json();
  } catch (err) {
    console.warn(`[ApiClient] Request to ${url} failed or offline. Using resilient fallback context:`, err);
    throw err;
  }
}

export const api = {
  // Check API health
  checkHealth: async () => {
    return fetchJson<{ status: string; service: string }>('/health');
  },

  // Categories
  getCategories: async (): Promise<Category[]> => {
    return fetchJson<Category[]>('/categories');
  },

  // Services
  getServices: async (categoryId?: string): Promise<Service[]> => {
    const query = categoryId ? `?category_id=${encodeURIComponent(categoryId)}` : '';
    return fetchJson<Service[]>(`/services${query}`);
  },

  getServiceById: async (serviceId: string): Promise<Service> => {
    return fetchJson<Service>(`/services/${serviceId}`);
  },

  // Specialists
  getSpecialists: async (): Promise<Specialist[]> => {
    return fetchJson<Specialist[]>('/specialists');
  },

  // Bookings
  createBooking: async (payload: BookingCreatePayload): Promise<BookingResponse> => {
    return fetchJson<BookingResponse>('/bookings', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  },

  getBooking: async (bookingId: string): Promise<BookingResponse> => {
    return fetchJson<BookingResponse>(`/bookings/${bookingId}`);
  },

  updateBookingStatus: async (bookingId: string, status: string, notes?: string): Promise<BookingResponse> => {
    return fetchJson<BookingResponse>(`/bookings/${bookingId}/status`, {
      method: 'PUT',
      body: JSON.stringify({ status, notes })
    });
  },

  // Tracking
  getLiveTracking: async (bookingId: string): Promise<TrackingResponse> => {
    return fetchJson<TrackingResponse>(`/tracking/${bookingId}`);
  }
};
