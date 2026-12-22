// Глобальное состояние клиентской части и простое событийное хранилище.
import { api } from './api.js';

export const state = {
  user: null,
  cart: null,
  demo: true,
  booted: false,
  catalogReturn: null, // сохранённые фильтры каталога при переходе в карточку/корзину
};

const listeners = new Map();

export function on(event, handler) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(handler);
  return () => listeners.get(event)?.delete(handler);
}

export function emit(event, payload) {
  const set = listeners.get(event);
  if (!set) return;
  for (const handler of [...set]) {
    try { handler(payload); } catch (err) { console.error('store listener error', err); }
  }
}

export function setCart(cart) {
  state.cart = cart || null;
  emit('cart:change', state.cart);
}

export async function loadCart() {
  if (!state.user || state.user.role !== 'client') {
    setCart(null);
    return null;
  }
  const cart = await api('/api/cart');
  setCart(cart);
  return cart;
}

export function cartPositions() {
  return state.cart ? state.cart.positions : 0;
}

export function resetSessionState() {
  state.user = null;
  state.cart = null;
  state.catalogReturn = null;
  emit('cart:change', null);
}

export function isStaff(user = state.user) {
  return !!user && (user.role === 'manager' || user.role === 'admin');
}
