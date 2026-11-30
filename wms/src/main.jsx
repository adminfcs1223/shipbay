import '@fontsource/archivo/400.css';
import '@fontsource/archivo/500.css';
import '@fontsource/archivo/600.css';
import '@fontsource/archivo/700.css';
import '@fontsource/archivo/800.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Capacitor } from '@capacitor/core';
import './wms.css';
import App from './App.jsx';

// Inside the iPad app (Capacitor): tag the page for the app-only styles in wms.css, and stop the screen zooming in each time
// a field takes focus (iOS zooms to any input under 16px; a scanner focuses fields all day). Pinch zoom still works.
if (Capacitor.isNativePlatform()) {
  document.documentElement.classList.add('native');
  const vp = document.querySelector('meta[name="viewport"]');
  if (vp && !/maximum-scale/.test(vp.content)) vp.setAttribute('content', `${vp.content}, maximum-scale=1`);
}

createRoot(document.getElementById('root')).render(<StrictMode><App /></StrictMode>);
