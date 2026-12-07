const fs=require('fs'),path=require('path'),assert=require('node:assert/strict'),asar=require('@electron/asar');
const a=path.resolve('release/win-unpacked/resources/app.asar');
const manifest=JSON.parse(asar.extractFile(a,'package.json').toString());assert.equal(manifest.version,'0.1.45');assert.equal(manifest.productName,'Timberline Studio');
const list=asar.listPackage(a),asset=list.find(x=>/[/\\]dist[/\\]assets[/\\]index-.*\.js$/.test(x));assert(asset,'packed JavaScript');
const js=asar.extractFile(a,asset.replace(/^[/\\]/,'')).toString();
for(const s of ['Surface form','Optional details','Fragment size','Stone coverage','Soil between stones','rockBuilder','scree','rocky soil','pitting','fossils','dolomite','Use as reference','Active look reference','resultReference'])assert(js.includes(s),'missing '+s);
for(const old of ['fine calcite mud with small shell fossil fragments and dissolution pits','a few small patches of pale lichen','tiny shell fragments, faint shallow wind ripples'])assert(!js.includes(old),'old hidden material defaults remain: '+old);
console.log('PASS packaged manifest 0.1.45, UI/forms/persistence markers and absence of old hidden decorations. Asset:',asset);

const bridge=asar.extractFile(a,'electron\\texgen.cjs').toString();for(const mark of ['useAsReference','texture-references','memory recycle'])assert(bridge.includes(mark),'missing bridge '+mark);console.log('PASS packed reference snapshot/pressure-recycle bridge.');
