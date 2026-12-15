export const logger = {
  info: (msg) => console.log('[CTI-AR] ℹ️', msg),
  success: (msg) => console.log('[CTI-AR] ✅', msg),
  error: (msg) => console.error('[CTI-AR] ❌', msg)
};