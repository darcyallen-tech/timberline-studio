'use strict';
/**
 * Minimal TF3 mod folder: mod.json (revision the scanner reads), mod.lua, strings.lua,
 * and the content folders ground and foliage export packs are copied into.
 */
const path = require('node:path');
const { sanitizePrefix } = require('./contentPack.cjs');

function modIdFrom(name) {
  const id = String(name || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return id || 'timberline_mod';
}

function luaString(value) {
  return String(value || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ');
}

function scaffoldFiles({ name, author, prefix, modId }) {
  const title = luaString(name);
  const who = luaString(author || 'Timberline Studio');
  const id = modId || modIdFrom(name);
  const exportPrefix = sanitizePrefix(prefix);
  const modLua = [
    'function data()',
    'return {',
    '\tinfo = {',
    '\t\tminorVersion = 0,',
    '\t\tseverityAdd = "NONE",',
    '\t\tseverityRemove = "NONE",',
    `\t\tname = _("${title}"),`,
    `\t\tdescription = _("${title}"),`,
    '\t\tauthors = {',
    '\t\t\t{',
    `\t\t\t\tname = "${who}",`,
    '\t\t\t\trole = "CREATOR",',
    '\t\t\t},',
    '\t\t},',
    '\t\ttags = { "asset" },',
    '\t},',
    '}',
    'end',
    '',
  ].join('\n');
  const stringsLua = [
    'function data()',
    'return {',
    '\ten = {',
    `\t\t["${title}"] = "${title}",`,
    '\t},',
    '}',
    'end',
    '',
  ].join('\n');
  const modJson = `${JSON.stringify({ modId: id, revision: 1, name: String(name || id), author: String(author || ''), exportPrefix }, null, 2)}\n`;
  return {
    'mod.json': modJson,
    'mod.lua': modLua,
    'strings.lua': stringsLua,
  };
}

const LAYOUT_DIRS = [
  'content/terrain/materials',
  'content/assets/vegetation',
];

function validateScaffold({ parentDir, name, author }) {
  if (!parentDir || !String(parentDir).trim()) return 'Choose a folder for the new mod.';
  const title = String(name || '').trim();
  if (!title) return 'Give the mod a name.';
  if (title.length > 80) return 'The mod name is too long.';
  const who = String(author || '').trim();
  if (!who) return 'Give the mod an author name.';
  if (/[\\/]/.test(title)) return 'The mod name cannot contain a slash.';
  return '';
}

/**
 * Plan the folder. `exists(dir)` is true when the destination is already there.
 * `protectedPath(dir)` refuses game and staging folders.
 */
function planScaffold({ parentDir, name, author, prefix, exists, protectedPath }) {
  const error = validateScaffold({ parentDir, name, author });
  if (error) return { ok: false, error };
  const modId = modIdFrom(name);
  const dir = path.join(String(parentDir).trim(), modId);
  if (protectedPath && protectedPath(dir)) {
    return { ok: false, error: 'That folder is inside a game or staging directory. Choose a folder you own outside the game.' };
  }
  if (exists && exists(dir)) return { ok: false, error: `A folder named ${modId} is already in that location. Nothing was written.` };
  return {
    ok: true,
    dir,
    modId,
    exportPrefix: sanitizePrefix(prefix),
    files: scaffoldFiles({ name: String(name).trim(), author: String(author).trim(), prefix, modId }),
    dirs: LAYOUT_DIRS.map((rel) => path.join(dir, rel)),
  };
}

module.exports = { modIdFrom, scaffoldFiles, LAYOUT_DIRS, validateScaffold, planScaffold };
