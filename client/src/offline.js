import { api } from './api.js';

/* Screenings captured with no signal are kept on the phone and sent later. Each has a client id, so a retry never creates a duplicate. */
const KEY = 'jk_queue';
const read = () => { try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { return []; } };
const write = (q) => { try { localStorage.setItem(KEY, JSON.stringify(q)); } catch { /* storage full */ } window.dispatchEvent(new Event('jk-queue')); };

export const pending = () => read().length;
export const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
function queue(type, pid, body) {
  const item = { type, clientId: newId(), pid, body: { ...body }, capturedAt: Date.now() };
  write([...read(), item]);
  return item;
}
export const queueScreening = (pid, body) => queue('screening', pid, body);
export const queueVisit = (pid, body) => queue('visit', pid, body);

let flushing = false;
export async function flush() {
  if (flushing || !navigator.onLine) return { sent: 0, failed: 0 };
  flushing = true;
  let sent = 0, failed = 0;
  try {
    for (const item of read()) {
      try {
        await api(`/patients/${item.pid}/${item.type === 'visit' ? 'visits' : 'screenings'}`, { method: 'POST', body: { ...item.body, clientId: item.clientId, capturedAt: item.capturedAt }, noRetryOffline: true });
        write(read().filter((x) => x.clientId !== item.clientId)); sent++;
      } catch (e) {
        if (e.offline || e.status === 401) break;        // still no signal, or signed out: try again later
        write(read().filter((x) => x.clientId !== item.clientId)); failed++;   // rejected by the server (invalid): drop it
      }
    }
  } finally { flushing = false; }
  return { sent, failed };
}
