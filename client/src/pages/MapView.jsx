import React, { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

/* Thin Leaflet wrapper. `markers`: [{lat,lng,r,color,label}]. Tiles come from OpenStreetMap when online; markers still draw without them. */
export default function MapView({ markers, height = 360, fit = true }) {
  const el = useRef(null), map = useRef(null), layer = useRef(null);
  useEffect(() => {
    map.current = L.map(el.current, { scrollWheelZoom: false }).setView([15.4, 78.3], 9);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '© OpenStreetMap contributors' }).addTo(map.current);
    layer.current = L.layerGroup().addTo(map.current);
    return () => { map.current.stop(); map.current.off(); map.current.remove(); };
  }, []);
  useEffect(() => {
    layer.current.clearLayers();
    const pts = [];
    for (const m of markers) {
      L.circleMarker([m.lat, m.lng], { radius: m.r || 10, color: m.color || '#b91c1c', fillColor: m.color || '#b91c1c', fillOpacity: 0.45, weight: 2 }).bindPopup(m.label || '').bindTooltip(m.short || '', { permanent: !!m.short, direction: 'top' }).addTo(layer.current);
      pts.push([m.lat, m.lng]);
    }
    if (fit && pts.length) map.current.fitBounds(pts, { padding: [40, 40], maxZoom: 13, animate: false });
    else if (pts.length) map.current.setView(pts[0], 14, { animate: false });
  }, [markers, fit]);
  return <div ref={el} style={{ height, borderRadius: 12, border: '1px solid var(--line)', zIndex: 0 }} role="img" aria-label="Map" />;
}
