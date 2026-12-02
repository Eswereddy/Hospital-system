import React from 'react';
import { useApp } from '../App.jsx';
import PersonApp from './PersonApp.jsx';
export default function Citizen() { const { patient } = useApp(); return <PersonApp pid={patient.id} />; }
