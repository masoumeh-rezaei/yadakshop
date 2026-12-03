import type { DriverLocation, DriverTask, HistoryDay, LoginResult, SavedPlace, User, UserRole } from './types';

export const API_URL = (import.meta.env.VITE_API_URL || 'http://localhost:3000').replace(/\/$/, '');

export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

const request = async <T>(path: string, options: RequestInit = {}, token?: string): Promise<T> => {
  const response = await fetch(`${API_URL}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
  });
  const body = await response.json().catch(() => null) as { message?: string; data?: T } | null;
  if (!response.ok) throw new ApiError(body?.message || 'ارتباط با سرور ناموفق بود.', response.status);
  return body?.data as T;
};

export const api = {
  login: (phone: string, password: string) => request<LoginResult>('/api/auth/login', {
    method: 'POST', body: JSON.stringify({ phone, password }),
  }),
  me: (token: string) => request<User>('/api/auth/me', {}, token),
  webPushConfig: (token: string) => request<{ publicKey: string }>('/api/web-push/config', { signal: AbortSignal.timeout(10_000) }, token),
  subscribeWebPush: (token: string, subscription: PushSubscriptionJSON) => request<null>('/api/web-push/subscription', {
    method: 'POST', body: JSON.stringify({ subscription }), signal: AbortSignal.timeout(10_000),
  }, token),
  unsubscribeWebPush: (token: string, endpoint: string) => request<null>('/api/web-push/subscription', {
    method: 'DELETE', body: JSON.stringify({ endpoint }), signal: AbortSignal.timeout(5000),
  }, token),
  testWebPush: (token: string, endpoint: string) => request<{ queued: boolean; delaySeconds: number }>('/api/web-push/test', {
    method: 'POST', body: JSON.stringify({ endpoint }), signal: AbortSignal.timeout(10_000),
  }, token),
  users: (token: string) => request<User[]>('/api/users', {}, token),
  tasks: (token: string, signal?: AbortSignal) => request<DriverTask[]>('/api/tasks', { signal }, token),
  taskCapabilities: async (token: string, signal?: AbortSignal) => {
    try { return await request<{ descriptions: boolean }>('/api/tasks/capabilities', { signal }, token); }
    catch (error) {
      if (error instanceof ApiError && error.status === 404) return { descriptions: false };
      throw error;
    }
  },
  setAssignment: (token: string, driverId: number, placeId: number, assigned: boolean, options: { description?: string; revision?: number } = {}) =>
    request<DriverTask | null>('/api/tasks/assignment', { method: 'PUT', body: JSON.stringify({ driverId, placeId, assigned, ...options }), signal: AbortSignal.timeout(15_000) }, token),
  latestLocations: (token: string) => request<DriverLocation[]>('/api/locations/latest', {}, token),
  locationHistory: (token: string, userId: number, signal?: AbortSignal, window?: { from: string; to: string }) => {
    const query = window ? `?${new URLSearchParams(window)}` : '';
    return request<DriverLocation[]>(`/api/locations/${userId}/history${query}`, { signal }, token);
  },
  locationHistoryDays: (token: string, userId: number, signal?: AbortSignal) =>
    request<HistoryDay[]>(`/api/locations/${userId}/history/days`, { signal }, token),
  places: (token: string) => request<SavedPlace[]>('/api/places', {}, token),
  createPlace: (token: string, input: { name: string; latitude: number; longitude: number }) =>
    request<SavedPlace>('/api/places', { method: 'POST', body: JSON.stringify(input) }, token),
  deletePlace: (token: string, id: number) =>
    request<void>(`/api/places/${id}`, { method: 'DELETE' }, token),
  createUser: (token: string, input: { phone: string; password: string; fullName: string; role: UserRole }) =>
    request<User>('/api/users', { method: 'POST', body: JSON.stringify(input) }, token),
  setUserStatus: (token: string, id: number, isActive: boolean) =>
    request<{ id: number; isActive: boolean }>(`/api/users/${id}/status`, {
      method: 'PATCH', body: JSON.stringify({ isActive }),
    }, token),
  deleteUser: (token: string, id: number) =>
    request<void>(`/api/users/${id}`, { method: 'DELETE' }, token),
};
