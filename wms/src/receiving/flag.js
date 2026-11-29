// The transferred Souled receiving (guided receiving) is shown only where VITE_GUIDED_RECEIVING=on AND the build does not point
// at ShipBay's production database. Production builds never show it until the owner approves the cut-over.
import { PRODUCTION_DB_REF } from '../nexusBridge.js';
const BASE = (import.meta.env && import.meta.env.VITE_SUPABASE_URL) || '';
export const GUIDED = ((import.meta.env && import.meta.env.VITE_GUIDED_RECEIVING) || '') === 'on' && !!BASE && !BASE.includes(PRODUCTION_DB_REF);
