'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const M = require('../electron/migrateDevPaths.cjs');

let n = 0;
function ok(v, msg) {
  assert(v, msg);
  n++;
}

function memIo(existing) {
  const files = new Map();
  for (const [p, kind] of Object.entries(existing)) {
    const norm = path.resolve(p);
    if (kind === 'dir' || (kind && kind.dirs)) {
      const children = (kind && kind.dirs) || [];
      files.set(norm.toLowerCase(), { type: 'dir', children });
    } else {
      files.set(norm.toLowerCase(), { type: 'file' });
    }
  }
  return {
    exists(p) {
      return files.has(path.resolve(p).toLowerCase());
    },
    isDir(p) {
      const e = files.get(path.resolve(p).toLowerCase());
      return !!(e && e.type === 'dir');
    },
    listDir(p) {
      const e = files.get(path.resolve(p).toLowerCase());
      return e && e.children ? e.children.slice() : [];
    },
  };
}

(async () => {
  M.configurePathRemap({
    from: 'C:\\Fixture\\Home',
    to: 'D:\\Fixture\\Work',
    folders: ['rock-studio', 'Rock Projects', 'PNW mod'],
  });
  const exporterOld = 'C:\\Fixture\\Home\\rock-studio\\tree_exporter\\export_tree.py';
  const exporterNew = 'D:\\Fixture\\Work\\rock-studio\\tree_exporter\\export_tree.py';
  const rockOld = 'C:\\Fixture\\Home\\PNW mod\\3D models\\Rock_GN_Proof';
  const rockNew = 'D:\\Fixture\\Work\\PNW mod\\3D models\\Rock_GN_Proof';
  const libOld = 'C:\\Fixture\\Home\\Rock Projects';
  const libNew = 'D:\\Fixture\\Work\\Rock Projects';

  let io = memIo({ [exporterNew]: 'file' });
  ok(M.remapMovedDevPath(exporterOld, io) === exporterNew, 'missing old exporter remaps');
  ok(M.remapMovedDevPath(exporterNew, io) === exporterNew, 'already-new path stays');
  io = memIo({});
  ok(M.remapMovedDevPath(exporterOld, io) === exporterOld, 'no remap when dest missing');

  ok(
    M.remapMovedDevPath('C:\\Fixture\\Home\\Documents\\notes.txt', memIo({ 'D:\\Fixture\\Work\\Documents\\notes.txt': 'file' })) ===
      'C:\\Fixture\\Home\\Documents\\notes.txt',
    'unrelated C:\\Fixture\\Home folder not remapped',
  );
  ok(
    M.remapMovedDevPath('C:\\Fixture\\Home\\rock-studio-extra\\x', memIo({ 'D:\\Fixture\\Work\\rock-studio-extra\\x': 'file' })) ===
      'C:\\Fixture\\Home\\rock-studio-extra\\x',
    'similar but unlisted folder not remapped',
  );
  ok(M.remapMovedDevPath('C:\\Fixture\\Home', memIo({ 'D:\\Fixture\\Work': 'dir' })) === 'C:\\Fixture\\Home', 'user home itself not remapped');
  ok(
    M.remapMovedDevPath('C:\\Program Files\\Blender Foundation\\Blender 5.2\\blender.exe', memIo({})) ===
      'C:\\Program Files\\Blender Foundation\\Blender 5.2\\blender.exe',
    'Program Files Blender path untouched',
  );

  io = memIo({ [rockNew]: 'dir' });
  ok(M.remapMovedDevPath(rockOld, io) === rockNew, 'rock export script root remaps');
  ok(M.remapMovedDevPath('C:/Fixture/Home/PNW mod/3D models/Rock_GN_Proof', io) === rockNew, 'forward slashes remapped');
  ok(
    M.remapMovedDevPath('c:\\fixture\\home\\pnw mod\\3D models\\Rock_GN_Proof', io) === rockNew,
    'case-insensitive prefix remapped',
  );

  io = memIo({
    [libOld]: { dirs: ['Textures'] },
    [libNew]: { dirs: ['Pacific_Northwest', 'Testing', 'PNW_Flora', 'My Rocks', 'Textures'] },
    [path.join(libOld, 'Textures')]: 'dir',
    [path.join(libNew, 'Pacific_Northwest')]: 'dir',
    [path.join(libNew, 'Testing')]: 'dir',
    [path.join(libNew, 'PNW_Flora')]: 'dir',
    [path.join(libNew, 'My Rocks')]: 'dir',
    [path.join(libNew, 'Textures')]: 'dir',
  });
  ok(M.remapMovedDevPath(libOld, io) === libNew, 'stub Rock Projects remaps to D:\\Fixture\\Work');

  io = memIo({
    [libOld]: { dirs: ['Pacific_Northwest', 'Textures'] },
    [libNew]: { dirs: ['Pacific_Northwest', 'Testing', 'Textures'] },
    [path.join(libOld, 'Pacific_Northwest')]: 'dir',
    [path.join(libOld, 'Textures')]: 'dir',
    [path.join(libNew, 'Pacific_Northwest')]: 'dir',
    [path.join(libNew, 'Testing')]: 'dir',
    [path.join(libNew, 'Textures')]: 'dir',
  });
  ok(M.remapMovedDevPath(libOld, io) === libOld, 'old library with real project folders is left alone');

  io = memIo({
    [libOld]: { dirs: ['ExtraProject'] },
    [libNew]: { dirs: ['Pacific_Northwest'] },
    [path.join(libOld, 'ExtraProject')]: 'dir',
    [path.join(libNew, 'Pacific_Northwest')]: 'dir',
  });
  ok(M.remapMovedDevPath(libOld, io) === libOld, 'old library with unique project is left alone');

  io = memIo({ [exporterNew]: 'file', 'D:\\Fixture\\Work\\rock-studio\\tree_exporter': 'dir', [rockNew]: 'dir', [libNew]: 'dir' });
  const changes = [];
  const deep = M.remapDeep(
    {
      libraryRoot: libOld,
      exportScriptPath: rockOld,
      nested: { scriptRoot: 'C:\\Fixture\\Home\\rock-studio\\tree_exporter', keep: 3 },
      list: [rockOld, 'C:\\Program Files\\Blender Foundation\\Blender 5.2\\blender.exe'],
    },
    io,
    changes,
  );
  ok(deep.libraryRoot === libNew && deep.exportScriptPath === rockNew, 'deep object paths remapped');
  ok(deep.nested.scriptRoot === 'D:\\Fixture\\Work\\rock-studio\\tree_exporter' && deep.nested.keep === 3, 'nested path remapped');
  ok(deep.list[0] === rockNew && deep.list[1].startsWith('C:\\Program Files'), 'array remaps only moved paths');
  ok(changes.length === 4, 'change log has four remaps');

  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'tl-migrate-'));
  const userData = path.join(dir, 'userData');
  const destLib = path.join(dir, 'library');
  const destProj = path.join(destLib, 'Pacific_Northwest');
  await fsp.mkdir(userData, { recursive: true });
  await fsp.mkdir(destProj, { recursive: true });
  const libraryJson = path.join(destLib, 'library.json');
  const projectJson = path.join(destProj, 'project.json');
  await fsp.writeFile(
    libraryJson,
    JSON.stringify({ libraryRoot: libOld, recentProjectIds: ['Pacific_Northwest'], version: 1 }, null, 2),
  );
  await fsp.writeFile(
    projectJson,
    JSON.stringify(
      {
        name: 'Pacific Northwest',
        blenderPath: 'C:\\Program Files\\Blender Foundation\\Blender 5.2\\blender.exe',
        exportScriptPath: rockOld,
        version: 2,
      },
      null,
      2,
    ),
  );
  await fsp.writeFile(path.join(userData, 'config.json'), JSON.stringify({ exportScriptPath: rockOld }, null, 2));

  const backupDir = path.join(dir, 'backup');
  const real = {
    exists(p) {
      const s = String(p);
      if (/^D:\\Fixture\\Work\\/i.test(s)) return true;
      if (/^C:\\Fixture\\Home\\(rock-studio|Rock Projects|PNW mod)(\\|$)/i.test(s)) return false;
      try {
        fs.accessSync(p);
        return true;
      } catch {
        return false;
      }
    },
    isDir(p) {
      const s = String(p);
      if (/^D:\\Fixture\\Work\\/i.test(s)) return true;
      if (/^C:\\Fixture\\Home\\(rock-studio|Rock Projects|PNW mod)(\\|$)/i.test(s)) return false;
      try {
        return fs.statSync(p).isDirectory();
      } catch {
        return false;
      }
    },
    listDir(p) {
      try {
        return fs.readdirSync(p);
      } catch {
        return [];
      }
    },
  };

  const report = await M.migrateSavedDevPaths({
    userData,
    defaultLibraryRoot: destLib,
    io: real,
    backupDir,
  });
  ok(report.libraryRoot === destLib, 'temp library root is not swapped for D:\\Fixture\\Work');
  ok(report.filesChanged.length === 3, 'config, library.json and project.json updated');
  const cfg = JSON.parse(await fsp.readFile(path.join(userData, 'config.json'), 'utf8'));
  const lib = JSON.parse(await fsp.readFile(libraryJson, 'utf8'));
  const proj = JSON.parse(await fsp.readFile(projectJson, 'utf8'));
  ok(cfg.exportScriptPath === rockNew, 'config.json remapped');
  ok(lib.libraryRoot === libNew, 'library.json remapped');
  ok(proj.exportScriptPath === rockNew, 'project.json exportScriptPath remapped');
  ok(proj.blenderPath.startsWith('C:\\Program Files'), 'blender path left on Program Files');
  ok(fs.readdirSync(backupDir).length === 3, 'backups written for three files');

  const again = await M.migrateSavedDevPaths({
    userData,
    defaultLibraryRoot: destLib,
    io: real,
    backupDir,
  });
  ok(again.filesChanged.length === 0, 'second run is idempotent');

  // Library params.json texture paths remap when the destination file exists.
  {
    const libRoot = path.join(dir, 'libparams');
    const assetDir = path.join(libRoot, 'Proj', 'Trees', 'Garry_Oak', 'library', 'garryoak_s1');
    await fsp.mkdir(assetDir, { recursive: true });
    const oldBark = 'C:\\Fixture\\Home\\PNW mod\\3D models\\Tree Textures Organized\\GarryOak\\bark.png';
    const newBark = 'D:\\Fixture\\Work\\PNW mod\\3D models\\Tree Textures Organized\\GarryOak\\bark.png';
    const oldLeaf = 'C:\\Fixture\\Home\\PNW mod\\3D models\\Tree Textures Organized\\GarryOak\\gone.png';
    const pj = path.join(assetDir, 'params.json');
    const raw = JSON.stringify({ species: 'garry_oak', bark_texture: oldBark, leaf_texture: oldLeaf, note: oldBark }, null, 2).replace(/\n/g, '\r\n') + '\r\n';
    await fsp.writeFile(pj, raw, 'utf8');
    const mem = memIo({ [newBark]: 'file' });
    const mixIo = { exists: (p) => (/PNW mod/i.test(String(p)) ? mem.exists(p) : fs.existsSync(p)), isDir: real.isDir, listDir: real.listDir };
    const bdir = path.join(dir, 'libparams_bak');
    const dry = await M.migrateLibraryParams({ libraryRoot: libRoot, io: mixIo, backupDir: bdir, dryRun: true });
    ok(dry.changed.length === 1 && (await fsp.readFile(pj, 'utf8')) === raw, 'library dry run reports but writes nothing');
    const r = await M.migrateLibraryParams({ libraryRoot: libRoot, io: mixIo, backupDir: bdir });
    const j = JSON.parse(await fsp.readFile(pj, 'utf8'));
    ok(r.scanned === 1 && r.changed.length === 1, 'library params scanned and changed');
    ok(j.bark_texture === newBark, 'bark texture remapped to D:\\Fixture\\Work');
    ok(j.leaf_texture === oldLeaf, 'missing target left as is');
    ok(j.note === oldBark, 'non-path key untouched');
    ok(r.unresolved.length === 1 && r.unresolved[0].key === 'leaf_texture', 'missing target reported');
    ok((await fsp.readFile(pj, 'utf8')).includes('\r\n'), 'CRLF kept');
    ok(fs.readdirSync(bdir).length === 1, 'params.json backed up before edit');
    const r2 = await M.migrateLibraryParams({ libraryRoot: libRoot, io: mixIo, backupDir: bdir });
    ok(r2.changed.length === 0, 'library remap is idempotent');
  }

  // 0.1.67: nested bark_moss.texture_dir (+ ui.bark_moss) and the "same files on F:" rule when the old C: copy still exists.
  {
    const libRoot = path.join(dir, 'libmoss');
    const assetDir = path.join(libRoot, 'Proj', 'Trees', 'Garry_Oak', 'library', 'garryoak_s2');
    await fsp.mkdir(assetDir, { recursive: true });
    const O = 'C:\\Fixture\\Home\\Rock Projects\\Textures\\Overlays\\';
    const N = 'D:\\Fixture\\Work\\Rock Projects\\Textures\\Overlays\\';
    const pj = path.join(assetDir, 'params.json');
    await fsp.writeFile(pj, JSON.stringify({ bark_moss: { enabled: true, texture_dir: O + 'Tree_moss_5' }, ui: { bark_moss: { texture_dir: O + 'Moss' } }, other: { texture_dir: O + 'Lichen' } }, null, 2), 'utf8');
    // C: Tree_moss_5 gone; C: Moss and Lichen still exist. Moss has the same files on F:, Lichen differs.
    const exist = new Set([N + 'Tree_moss_5', N + 'Moss', N + 'Lichen', O + 'Moss', O + 'Lichen'].map((p) => p.toLowerCase()));
    const fake = (p) => /^(C:\\Fixture\\Home|D:\\Fixture\\Work)\\Rock Projects\\Textures/i.test(String(p));
    const io2 = {
      exists: (p) => (fake(p) ? exist.has(String(p).toLowerCase()) : fs.existsSync(p)),
      isDir: (p) => (fake(p) ? exist.has(String(p).toLowerCase()) : real.isDir(p)),
      listDir: (p) => (fake(p) ? ['a.png'] : real.listDir(p)),
    };
    const files = { [O + 'Moss\\a.png']: 'h1', [N + 'Moss\\a.png']: 'h1', [O + 'Lichen\\a.png']: 'h2', [N + 'Lichen\\a.png']: 'h3' };
    const cio = {
      isFile: (p) => p in files,
      isDir: (p) => exist.has(String(p).toLowerCase()),
      listDir: () => ['a.png'],
      hash: (p) => files[p] || null,
    };
    // sameContent joins with path.join ('/' on Linux, '\\' on Windows); normalise for the stub
    const cio2 = { ...cio, isFile: (p) => files[p.replace(/\//g, '\\')] !== undefined, hash: (p) => files[p.replace(/\//g, '\\')] || null };
    const r = await M.migrateLibraryParams({ libraryRoot: libRoot, io: io2, contentIo: cio2, backupDir: path.join(dir, 'libmoss_bak') });
    const j = JSON.parse(await fsp.readFile(pj, 'utf8'));
    ok(j.bark_moss.texture_dir === N + 'Tree_moss_5', 'nested bark_moss.texture_dir remapped (C: copy gone)');
    ok(j.ui.bark_moss.texture_dir === N + 'Moss', 'ui.bark_moss remapped when F: has the same files');
    ok(j.other.texture_dir === O + 'Lichen' && r.differs.length === 1, 'kept and reported when the F: copy differs');
    ok(r.changed[0].changes.some((c) => c.why === 'same files at destination'), 'change reason recorded');
  }

  // Library root after #37 removed DEFAULT_LIBRARY_ROOT. An unset config must keep a
  // legacy library (and record it) instead of opening an empty Documents library.
  {
    const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.cjs'), 'utf8');
    ok(mainSrc.includes('adoptLibraryRoot('), 'startup adopts the library root and runs dev-path migration');
    ok(!mainSrc.includes('DEFAULT_LIBRARY_ROOT'), 'startup does not reference the removed DEFAULT_LIBRARY_ROOT');
    ok(!mainSrc.includes('Rock Projects'), 'personal library paths stay in the migration helper');

    const alex = 'C:\\Users\\Alex';
    const candidates = M.legacyLibraryCandidates({ home: alex });
    ok(candidates.length === 1 && candidates[0] === 'C:\\Users\\Alex\\Rock Projects', 'the only built-in candidate is <home>/Rock Projects');
    ok(!candidates.join('\n').includes('Fixture'), 'built-in candidates do not name a private root');
    const withExtra = M.legacyLibraryCandidates({ home: alex, extra: ['D:\\Fixture\\Work\\Rock Projects'] });
    ok(withExtra[0] === 'C:\\Users\\Alex\\Rock Projects' && withExtra[1] === 'D:\\Fixture\\Work\\Rock Projects', 'an opt-in extra follows the home folder');
    const prevLegacy = process.env.TIMBERLINE_LEGACY_LIBRARIES;
    process.env.TIMBERLINE_LEGACY_LIBRARIES = 'D:\\OptIn\\Library';
    const fromEnv = M.legacyLibraryCandidates({ home: alex });
    if (prevLegacy === undefined) delete process.env.TIMBERLINE_LEGACY_LIBRARIES;
    else process.env.TIMBERLINE_LEGACY_LIBRARIES = prevLegacy;
    ok(fromEnv[1] === 'D:\\OptIn\\Library', 'TIMBERLINE_LEGACY_LIBRARIES adds a candidate');

    const pre = 'D:\\Fixture\\Work\\Rock Projects';
    const oldHome = 'C:\\Fixture\\Home\\Rock Projects';
    const generic = 'C:\\Users\\Alex\\Rock Projects';
    const docs = 'C:\\Users\\Alex\\Documents';
    const scripted = (paths) => {
      const items = paths.map((entry) => ({
        raw: String(entry.path).replace(/\//g, '\\').replace(/\\+$/, ''),
        kind: entry.kind,
        text: entry.text,
      }));
      const byKey = new Map(items.map((item) => [item.raw.toLowerCase(), item]));
      const slash = (p) => String(p).replace(/\//g, '\\').replace(/\\+$/, '');
      return {
        exists(p) {
          return byKey.has(slash(p).toLowerCase());
        },
        isDir(p) {
          return byKey.get(slash(p).toLowerCase())?.kind === 'dir';
        },
        listDir(p) {
          const prefix = slash(p).toLowerCase() + '\\';
          const names = [];
          const seen = new Set();
          for (const item of items) {
            if (!item.raw.toLowerCase().startsWith(prefix)) continue;
            const name = item.raw.slice(prefix.length).split('\\')[0];
            const key = name.toLowerCase();
            if (!name || seen.has(key)) continue;
            seen.add(key);
            names.push(name);
          }
          return names;
        },
        readFile(p) {
          const item = byKey.get(slash(p).toLowerCase());
          if (!item || item.text == null) throw new Error('no library text for ' + p);
          return item.text;
        },
      };
    };
    const both = scripted([
      { path: pre, kind: 'dir' },
      { path: pre + '\\library.json', kind: 'file' },
      { path: pre + '\\Terrain', kind: 'dir' },
      { path: pre + '\\Terrain\\project.json', kind: 'file' },
      { path: generic, kind: 'dir' },
      { path: generic + '\\library.json', kind: 'file' },
      { path: generic + '\\Other', kind: 'dir' },
      { path: generic + '\\Other\\project.json', kind: 'file' },
    ]);
    const preferred = M.resolveLibraryRootChoice({ documentsDir: docs, home: alex, io: both, legacyCandidates: withExtra });
    ok(preferred.root === generic && preferred.source === 'legacy' && preferred.persist, 'unset root prefers <home>/Rock Projects over an extra candidate');
    const onlyExtra = scripted([
      { path: pre, kind: 'dir' },
      { path: pre + '\\library.json', kind: 'file' },
      { path: pre + '\\Terrain', kind: 'dir' },
      { path: pre + '\\Terrain\\project.json', kind: 'file' },
    ]);
    const extraChoice = M.resolveLibraryRootChoice({ documentsDir: docs, home: alex, io: onlyExtra, legacyCandidates: withExtra });
    ok(extraChoice.root === pre && extraChoice.source === 'legacy' && extraChoice.persist, 'an opt-in extra library is kept when the home folder is not a library');

    const onlyGeneric = scripted([
      { path: generic, kind: 'dir' },
      { path: generic + '\\Terrain', kind: 'dir' },
      { path: generic + '\\Terrain\\project.json', kind: 'file' },
    ]);
    const genericChoice = M.resolveLibraryRootChoice({ documentsDir: docs, home: alex, io: onlyGeneric });
    ok(
      genericChoice.root === generic && genericChoice.source === 'legacy' && genericChoice.persist,
      'unset root uses C:\\Users\\<user>\\Rock Projects when that library exists',
    );

    const stub = scripted([
      { path: oldHome, kind: 'dir' },
      { path: oldHome + '\\library.json', kind: 'file' },
      { path: oldHome + '\\Textures', kind: 'dir' },
      { path: pre, kind: 'dir' },
      { path: pre + '\\library.json', kind: 'file' },
      { path: pre + '\\Terrain', kind: 'dir' },
      { path: pre + '\\Terrain\\project.json', kind: 'file' },
    ]);
    const remapped = M.resolveLibraryRootChoice({
      documentsDir: docs,
      legacyCandidates: [oldHome],
      io: stub,
    });
    ok(remapped.root === pre && remapped.persist, 'a stub C:\\Fixture\\Home\\Rock Projects resolves to the D:\\Fixture\\Work library');

    const savedChoice = M.resolveLibraryRootChoice({
      saved: 'D:\\Custom Library',
      documentsDir: docs,
      home: alex,
      io: both,
    });
    ok(
      savedChoice.root === 'D:\\Custom Library' && savedChoice.source === 'saved' && savedChoice.persist === false,
      'a set libraryRoot is not replaced by a legacy candidate',
    );

    const emptyLibraryJson = JSON.stringify({
      libraryRoot: generic,
      recentProjectIds: [],
      projects: [],
      version: 1,
    });
    const emptyJson = scripted([
      { path: generic, kind: 'dir' },
      { path: generic + '\\library.json', kind: 'file', text: emptyLibraryJson },
      { path: generic + '\\Textures', kind: 'dir' },
    ]);
    const emptyJsonChoice = M.resolveLibraryRootChoice({ documentsDir: docs, home: alex, io: emptyJson });
    ok(
      emptyJsonChoice.source === 'fresh' &&
        emptyJsonChoice.persist === false &&
        emptyJsonChoice.root === 'C:\\Users\\Alex\\Documents\\Timberline Studio',
      'library.json with no projects and no project folders is not a legacy library',
    );
    const emptyWithFolder = scripted([
      { path: generic, kind: 'dir' },
      { path: generic + '\\library.json', kind: 'file', text: emptyLibraryJson },
      { path: generic + '\\Terrain', kind: 'dir' },
      { path: generic + '\\Terrain\\project.json', kind: 'file', text: '{}' },
    ]);
    const folderChoice = M.resolveLibraryRootChoice({ documentsDir: docs, home: alex, io: emptyWithFolder });
    ok(
      folderChoice.root === generic && folderChoice.source === 'legacy' && folderChoice.persist,
      'a project folder still counts when library.json lists no projects',
    );
    const namedOnly = scripted([
      { path: generic, kind: 'dir' },
      {
        path: generic + '\\library.json',
        kind: 'file',
        text: JSON.stringify({ recentProjectIds: ['Terrain'], version: 1 }),
      },
    ]);
    const namedChoice = M.resolveLibraryRootChoice({ documentsDir: docs, home: alex, io: namedOnly });
    ok(
      namedChoice.root === generic && namedChoice.source === 'legacy' && namedChoice.persist,
      'library.json that names a project is a legacy library even without the folder',
    );

    const fsIo = {
      exists: (p) => fs.existsSync(p),
      isDir(p) {
        try {
          return fs.statSync(p).isDirectory();
        } catch {
          return false;
        }
      },
      listDir(p) {
        try {
          return fs.readdirSync(p);
        } catch {
          return [];
        }
      },
    };
    const devIo = {
      exists(p) {
        const s = String(p).replace(/\//g, '\\');
        if (/^D:\\Fixture\\Work\\/i.test(s)) return true;
        if (/^C:\\Fixture\\Home\\/i.test(s)) return false;
        return fs.existsSync(p);
      },
      isDir(p) {
        const s = String(p).replace(/\//g, '\\');
        if (/^D:\\Fixture\\Work\\/i.test(s)) return true;
        if (/^C:\\Fixture\\Home\\/i.test(s)) return false;
        try {
          return fs.statSync(p).isDirectory();
        } catch {
          return false;
        }
      },
      listDir(p) {
        const s = String(p).replace(/\//g, '\\');
        if (/^D:\\Fixture\\Work\\/i.test(s) || /^C:\\Fixture\\Home\\/i.test(s)) return [];
        try {
          return fs.readdirSync(p);
        } catch {
          return [];
        }
      },
    };

    const rockOld = 'C:\\Fixture\\Home\\PNW mod\\3D models\\Rock_GN_Proof';
    const rockNew = 'D:\\Fixture\\Work\\PNW mod\\3D models\\Rock_GN_Proof';
    const rootDir = path.join(dir, 'library-root');
    const documentsDir = path.join(rootDir, 'Documents');
    const legacy = path.join(rootDir, 'legacy');
    const legacyProject = path.join(legacy, 'Terrain', 'project.json');
    const legacyUser = path.join(rootDir, 'legacy-user');
    await fsp.mkdir(path.join(legacy, 'Terrain'), { recursive: true });
    await fsp.mkdir(legacyUser, { recursive: true });
    await fsp.writeFile(
      path.join(legacy, 'library.json'),
      JSON.stringify({ libraryRoot: legacy, recentProjectIds: ['Terrain'], version: 1 }, null, 2),
    );
    await fsp.writeFile(
      legacyProject,
      JSON.stringify({ name: 'Terrain', exportScriptPath: rockOld, version: 2 }, null, 2),
    );
    await fsp.writeFile(
      path.join(legacyUser, 'config.json'),
      JSON.stringify({ version: 1, exportScriptPath: rockOld }, null, 2),
    );
    const fixtureRemap = {
      from: 'C:\\Fixture\\Home',
      to: 'D:\\Fixture\\Work',
      folders: ['rock-studio', 'Rock Projects', 'PNW mod'],
    };
    const adopted = await M.adoptLibraryRoot({
      userData: legacyUser,
      documentsDir,
      legacyCandidates: [legacy],
      pathRemap: fixtureRemap,
      io: devIo,
      backupDir: path.join(rootDir, 'legacy-bak'),
    });
    const adoptedCfg = JSON.parse(await fsp.readFile(path.join(legacyUser, 'config.json'), 'utf8'));
    const adoptedProject = JSON.parse(await fsp.readFile(legacyProject, 'utf8'));
    ok(adopted.source === 'legacy' && adopted.persisted === true, 'unset libraryRoot with a legacy library persists it');
    ok(adopted.libraryRoot === legacy && adoptedCfg.libraryRoot === legacy, 'legacy library is the root that gets saved');
    ok(adoptedCfg.version === 1, 'persisting libraryRoot keeps the other config keys');
    ok(adoptedCfg.exportScriptPath === rockNew, 'migration rewrites saved dev paths before libraryRoot is recorded');
    ok(adoptedProject.exportScriptPath === rockNew, 'migration runs against the legacy library, not an empty fallback');
    ok(
      adopted.filesChanged.some((file) => path.basename(file) === 'project.json'),
      'dev-path migration reports the legacy project',
    );
    ok(!fs.existsSync(path.join(documentsDir, 'Timberline Studio')), 'a legacy library does not create Documents/Timberline Studio');

    const freshUser = path.join(rootDir, 'fresh-user');
    const emptyLegacy = path.join(rootDir, 'empty-rock');
    await fsp.mkdir(freshUser, { recursive: true });
    await fsp.mkdir(emptyLegacy, { recursive: true });
    await fsp.writeFile(path.join(freshUser, 'config.json'), JSON.stringify({ version: 1 }, null, 2));
    const fresh = await M.adoptLibraryRoot({
      userData: freshUser,
      documentsDir,
      legacyCandidates: [path.join(rootDir, 'missing-rock'), emptyLegacy],
      io: fsIo,
      backupDir: path.join(rootDir, 'fresh-bak'),
    });
    const freshCfg = JSON.parse(await fsp.readFile(path.join(freshUser, 'config.json'), 'utf8'));
    ok(fresh.source === 'fresh' && fresh.persisted === false, 'unset libraryRoot with no legacy library stays unpersisted');
    ok(fresh.libraryRoot === path.join(documentsDir, 'Timberline Studio'), 'fresh install falls back to Documents/Timberline Studio');
    ok(freshCfg.version === 1 && freshCfg.libraryRoot === undefined, 'fresh fallback does not write libraryRoot');
    ok(fresh.filesChanged.length === 0, 'migration runs and finds nothing to rewrite on a fresh install');

    const profileHome = path.join(rootDir, 'fresh-profile');
    const rockProjects = path.join(profileHome, 'Rock Projects');
    const profileUser = path.join(rootDir, 'fresh-profile-user');
    await fsp.mkdir(rockProjects, { recursive: true });
    await fsp.mkdir(profileUser, { recursive: true });
    await fsp.writeFile(path.join(profileUser, 'config.json'), JSON.stringify({ version: 1 }, null, 2));
    await fsp.writeFile(
      path.join(rockProjects, 'library.json'),
      JSON.stringify({ libraryRoot: rockProjects, recentProjectIds: [], projects: [], version: 1 }, null, 2),
    );
    const adoptedEmpty = await M.adoptLibraryRoot({
      userData: profileUser,
      documentsDir,
      home: profileHome,
      io: fsIo,
    });
    const adoptedEmptyCfg = JSON.parse(await fsp.readFile(path.join(profileUser, 'config.json'), 'utf8'));
    ok(
      adoptedEmpty.source === 'fresh' && adoptedEmpty.persisted === false,
      'a fresh profile does not adopt Rock Projects when library.json has no projects',
    );
    ok(
      adoptedEmpty.libraryRoot === path.join(documentsDir, 'Timberline Studio'),
      'that fresh profile uses Documents/Timberline Studio',
    );
    ok(adoptedEmptyCfg.version === 1 && adoptedEmptyCfg.libraryRoot === undefined, 'the empty library is not written back as libraryRoot');

    const custom = 'D:\\Custom Library';
    const setUser = path.join(rootDir, 'set-user');
    await fsp.mkdir(setUser, { recursive: true });
    await fsp.writeFile(
      path.join(setUser, 'config.json'),
      JSON.stringify({ libraryRoot: custom, version: 4, exportScriptPath: rockOld }, null, 2),
    );
    const kept = await M.adoptLibraryRoot({
      userData: setUser,
      documentsDir,
      legacyCandidates: [legacy],
      pathRemap: fixtureRemap,
      io: devIo,
      backupDir: path.join(rootDir, 'set-bak'),
    });
    const keptCfg = JSON.parse(await fsp.readFile(path.join(setUser, 'config.json'), 'utf8'));
    ok(kept.source === 'saved' && kept.persisted === false, 'a set libraryRoot is not persisted over');
    ok(kept.libraryRoot === custom && keptCfg.libraryRoot === custom, 'set libraryRoot is untouched');
    ok(keptCfg.version === 4 && keptCfg.exportScriptPath === rockNew, 'migration still rewrites other saved paths');
    ok(
      kept.filesChanged.some((file) => path.basename(file) === 'config.json'),
      'migration runs when libraryRoot is already set',
    );
  }


  await fsp.rm(dir, { recursive: true, force: true });
  console.log('PASS', n, 'dev-path migration checks');
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});