import React, { useState, useEffect } from 'react';
import { api } from '../api.js';
import { useApp } from '../App.jsx';
import { Tabs } from './ui.jsx';
import Home from './tabs/Home.jsx';
import Risk from './tabs/Risk.jsx';
import Family from './tabs/Family.jsx';
import Care from './tabs/Care.jsx';
import Cover from './tabs/Cover.jsx';
import Sos from './tabs/Sos.jsx';
import Ambulance from './tabs/Ambulance.jsx';
import Rehab from './tabs/Rehab.jsx';
import Wearable from './tabs/Wearable.jsx';
import Reports from './tabs/Reports.jsx';
import Timeline from './Timeline.jsx';
import Medicines from './tabs/Medicines.jsx';
import HealthId from './tabs/HealthId.jsx';
import MotherChild from './tabs/MotherChild.jsx';
import Blood from './tabs/Blood.jsx';
import Hospitals from './tabs/Hospitals.jsx';
import AutoSosBanner from './AutoSosBanner.jsx';

/* The same set of tabs serves a citizen (their own record) and a volunteer (a person they look after). */
export default function PersonApp({ pid, start = 'home' }) {
  const { t } = useApp();
  const [tab, setTab] = useState('home');
  const [p, setP] = useState(null);
  const refresh = () => api(`/patients/${pid}`).then(setP).catch(() => {});
  useEffect(() => { setP(null); setTab(start); refresh(); }, [pid, start]);
  if (!p) return <main><p className="muted">Loading…</p></main>;
  const props = { pid, person: p, refresh, go: setTab };
  const tabs = [['home', t('Home')], ['risk', t('Risk check')], ['family', t('Family health')], ['care', t('Teleconsult')], ['cover', t('Cover')], ['sos', t('SOS')], ['ambulance', t('Ambulance')], ['blood', t('Blood')], ['hospitals', t('Hospitals')], ['trends', 'Trends'], ['reports', 'Reports'], ['meds', 'Medicines'], ...(p.sex === 'F' ? [['mch', 'Mother & child']] : []), ['rehab', t('Rehab')], ['wear', t('Wearable')], ['id', t('Health ID')]];
  return (
    <>
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      <main>
        <AutoSosBanner pid={pid} />
        {tab === 'home' && <Home {...props} />}
        {tab === 'risk' && <Risk {...props} />}
        {tab === 'family' && <Family {...props} />}
        {tab === 'care' && <Care {...props} />}
        {tab === 'cover' && <Cover {...props} />}
        {tab === 'sos' && <Sos {...props} />}
        {tab === 'ambulance' && <Ambulance {...props} />}
        {tab === 'blood' && <Blood {...props} />}
        {tab === 'hospitals' && <Hospitals {...props} />}
        {tab === 'trends' && <Timeline pid={pid} />}
        {tab === 'reports' && <Reports {...props} />}
        {tab === 'meds' && <Medicines {...props} />}
        {tab === 'mch' && <MotherChild {...props} />}
        {tab === 'rehab' && <Rehab {...props} />}
        {tab === 'wear' && <Wearable {...props} />}
        {tab === 'id' && <HealthId {...props} />}
      </main>
    </>
  );
}
