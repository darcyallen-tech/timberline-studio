'use strict';
/**
 * Rewrite published category tokens (pnw_fl_, pnw_flora, pnw_sp_, and the tl_ forms)
 * to the active export prefix. pnw_ with the PNW pack loaded is unchanged.
 */
function sanitizePrefix(p) {
  const s = String(p || '').replace(/[^A-Za-z0-9_-]/g, '');
  if (!s) return 'tl_';
  return s.endsWith('_') ? s : `${s}_`;
}

function rewritePrefixText(text, prefix) {
  const p = sanitizePrefix(prefix);
  return String(text).replace(/\b(?:pnw_|tl_)(?=fl_|sp_|flora\b)/g, p);
}

function rewriteValue(value, prefix) {
  if (typeof value === 'string') return rewritePrefixText(value, prefix);
  if (Array.isArray(value)) return value.map((v) => rewriteValue(v, prefix));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = rewriteValue(v, prefix);
    return out;
  }
  return value;
}

/** Copy a foliage catalog record with tf3 category strings on the active prefix. The pnw_flora status key stays. */
function rewriteFoliageRecord(record, prefix) {
  if (!record || typeof record !== 'object') return record;
  if (!record.tf3) return { ...record };
  return { ...record, tf3: rewriteValue(record.tf3, prefix) };
}

module.exports = { sanitizePrefix, rewritePrefixText, rewriteValue, rewriteFoliageRecord };
