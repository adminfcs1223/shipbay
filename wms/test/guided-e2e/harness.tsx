// The transferred guided receiving screen on its own, signed in as a floor employee (or ?role=shipbay_admin).
import { createRoot } from 'react-dom/client';
import '@fontsource/archivo/400.css'; import '@fontsource/archivo/600.css'; import '@fontsource/archivo/700.css'; import '@fontsource/archivo/800.css';
import '../../src/wms.css';
// @ts-expect-error plain JS module
import { useBridgeToken } from '../../src/nexusBridge.js';
import GuidedReceiving from '../../src/receiving/GuidedReceiving';
useBridgeToken(async () => 'TEST-USER-TOKEN');
if (!location.hash.startsWith('#guided')) location.hash = '#guided';
const role = new URLSearchParams(location.search).get('role') || 'wms_employee';
createRoot(document.getElementById('root')!).render(<div style={{ padding: 16, maxWidth: 1100, margin: '0 auto' }}><GuidedReceiving me={{ id: 'u-floor', role }} /></div>);
