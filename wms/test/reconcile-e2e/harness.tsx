// The transferred Pallets & Reconciliation screen on its own, signed in as a ShipBay admin (or ?role=wms_employee).
import { createRoot } from 'react-dom/client';
import '@fontsource/archivo/400.css'; import '@fontsource/archivo/600.css'; import '@fontsource/archivo/700.css'; import '@fontsource/archivo/800.css';
import '../../src/wms.css';
// @ts-expect-error plain JS module
import { useBridgeToken } from '../../src/nexusBridge.js';
import Reconciliation from '../../src/receiving/Reconciliation';
useBridgeToken(async () => 'TEST-ADMIN-TOKEN');
const role = new URLSearchParams(location.search).get('role') || 'shipbay_admin';
createRoot(document.getElementById('root')!).render(<div style={{ padding: 16, maxWidth: 1100, margin: '0 auto' }}><Reconciliation me={{ id: 'u-admin', role }} /></div>);
