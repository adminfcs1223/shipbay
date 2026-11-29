// The TanStack Start server functions become the WMS bridge calls in lib/receiving/guided.functions.ts and
// lib/nexus/nexus.functions.ts; useServerFn is then the function itself.
export const useServerFn = <T,>(fn: T): T => fn;
