'use strict';
/** Grass slot names follow the active export prefix (tl_ unless a content pack sets another). */
const { sanitizePrefix } = require('./contentPack.cjs');

function grassSlotPattern(prefix) {
  const p = sanitizePrefix(prefix).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${p}[A-Za-z0-9_]+$`);
}

function validGrassSlot(slot, prefix) {
  return grassSlotPattern(prefix).test(String(slot || ''));
}

function invalidGrassSlotMessage(slot, prefix) {
  const p = sanitizePrefix(prefix);
  return `Invalid slot: ${slot}. Grass slot replacement accepts names that start with ${p} (letters, digits, and underscores).`;
}

module.exports = { grassSlotPattern, validGrassSlot, invalidGrassSlotMessage };
