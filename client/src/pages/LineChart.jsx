import React from 'react';

/* Small dependency-free line chart. Time on x, one or more series, dashed reference lines, direct end labels, tooltips on points. */
const fmtDate = (t) => new Date(t).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' });

export default function LineChart({ title, series, refs = [], unit = '', height = 200, yMin, yMax }) {
  const pts = series.flatMap((s) => s.points);
  if (!pts.length) return null;
  const W = 640, H = height, L = 44, R = 40, T = 14, B = 26;
  const ts = pts.map((p) => p.t), t0 = Math.min(...ts), t1 = Math.max(...ts);
  const vals = [...pts.map((p) => p.v), ...refs.map((r) => r.v)];
  const vmin = Math.min(...vals), vmax = Math.max(...vals), pad = Math.max((vmax - vmin) * 0.18, vmax * 0.02, 0.2);
  const lo = yMin ?? vmin - pad, hi = yMax ?? vmax + pad;
  const dec = hi - lo <= 12 ? 1 : 0;
  const x = (t) => (t1 === t0 ? (L + W - R) / 2 : L + ((t - t0) / (t1 - t0)) * (W - L - R));
  const y = (v) => T + (1 - (v - lo) / (hi - lo || 1)) * (H - T - B);
  const ticks = [0, 1, 2, 3].map((i) => +(lo + ((hi - lo) * i) / 3).toFixed(dec));
  const summary = series.map((s) => `${s.name}: ${s.points.map((p) => p.v).join(', ')}`).join('. ');
  return (
    <figure style={{ margin: '0 0 1rem' }}>
      <figcaption className="small" style={{ fontWeight: 600 }}>{title}{unit ? <span className="muted"> ({unit})</span> : null}</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`${title}. ${summary}`}>
        {ticks.map((v) => <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="var(--line)" /><text x={L - 6} y={y(v) + 4} textAnchor="end" fontSize="11" fill="var(--muted)">{v}</text></g>)}
        {refs.map((r) => <g key={r.v}><line x1={L} x2={W - R} y1={y(r.v)} y2={y(r.v)} stroke="var(--urg)" strokeDasharray="5 4" strokeWidth="1.2" /><text x={L + 4} y={y(r.v) - 4} fontSize="10" fill="var(--urg)">{r.label || r.v}</text></g>)}
        {[t0, t1].map((t, i) => (i === 1 && t1 === t0 ? null : <text key={t} x={x(t)} y={H - 6} textAnchor={i ? 'end' : 'start'} fontSize="11" fill="var(--muted)">{fmtDate(t)}</text>))}
        {series.map((s) => {
          const last = s.points[s.points.length - 1];
          return (
            <g key={s.key}>
              {s.points.length > 1 && <polyline fill="none" stroke={s.color} strokeWidth="2.2" strokeLinejoin="round" points={s.points.map((p) => `${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ')} />}
              {s.points.map((p, i) => <circle key={i} cx={x(p.t)} cy={y(p.v)} r="4" fill={s.color}><title>{`${s.name} ${p.v}${unit ? ' ' + unit : ''} on ${fmtDate(p.t)}${p.note ? ' (' + p.note + ')' : ''}`}</title></circle>)}
              <text x={x(last.t) + 7} y={y(last.v) + 4} fontSize="12" fontWeight="700" fill={s.color}>{last.v}</text>
            </g>
          );
        })}
      </svg>
      {series.length > 1 && <div className="small row" style={{ gap: '1rem' }}>{series.map((s) => <span key={s.key}><span style={{ color: s.color }}>●</span> {s.name}</span>)}</div>}
    </figure>
  );
}
