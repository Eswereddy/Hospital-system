const KEY = 'jk_token';
let token = null;
try { token = localStorage.getItem(KEY); } catch { /* storage blocked */ }

export const getToken = () => token;
export function setToken(t) {
  token = t;
  try { t ? localStorage.setItem(KEY, t) : localStorage.removeItem(KEY); } catch { /* ignore */ }
}

/* Reads needed to keep working with no signal are remembered after each successful fetch. */
const CACHEABLE = /^\/(followups|work-report|patients\?q=|patients\/\d+(\/screenings|\/medicines|\/contacts|\/followup)?)$/;
const ck = (p) => `jk_c:${p}`;

export async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  } catch {
    if (method === 'GET' && CACHEABLE.test(path)) { try { const c = localStorage.getItem(ck(path)); if (c) return JSON.parse(c); } catch { /* ignore */ } }
    const err = new Error('No internet connection'); err.offline = true; throw err;
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const err = new Error((data && data.error) || `Request failed (${res.status})`);
    err.status = res.status; err.data = data;
    if (res.status === 401 && token) { setToken(null); window.dispatchEvent(new Event('jk-logout')); }
    throw err;
  }
  if (method === 'GET' && CACHEABLE.test(path)) { try { localStorage.setItem(ck(path), JSON.stringify(data)); } catch { /* storage full */ } }
  return data;
}

/* Fetch a file with the sign-in header and hand it to the browser as a download (a plain link cannot send the token). */
export async function download(path, fallbackName = 'file.pdf') {
  let res;
  try { res = await fetch(`/api${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} }); } catch { const e = new Error('No internet connection'); e.offline = true; throw e; }
  if (!res.ok) { let m = `Download failed (${res.status})`; try { m = (await res.json()).error || m; } catch { /* not json */ } throw new Error(m); }
  const m = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '');
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a'); a.href = url; a.download = m ? m[1] : fallbackName; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/* tiny event bus fed by one EventSource per session */
const listeners = {};
export const on = (type, fn) => { (listeners[type] ||= new Set()).add(fn); return () => listeners[type].delete(fn); };
let es = null;
export function connectEvents() {
  closeEvents();
  if (!token) return;
  es = new EventSource(`/api/events?token=${encodeURIComponent(token)}`);
  for (const type of ['notification', 'message', 'sos']) {
    es.addEventListener(type, (e) => { let d = {}; try { d = JSON.parse(e.data); } catch { /* ignore */ } (listeners[type] || []).forEach((fn) => fn(d)); });
  }
}
export function closeEvents() { if (es) { es.close(); es = null; } }
