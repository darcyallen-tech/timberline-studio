// Run from the Timberline project root. Test bundles and fixtures stay in .backups.
const eb=require('esbuild'),fs=require('fs'),assert=require('node:assert/strict');
eb.buildSync({entryPoints:['src/components/Controls.tsx'],bundle:true,platform:'node',format:'cjs',packages:'external',jsx:'automatic',outfile:'.backups/_rock_controls.cjs'});
eb.buildSync({entryPoints:['src/lib/proxyRock.ts'],bundle:true,platform:'node',format:'cjs',packages:'external',outfile:'.backups/_rock_proxy.cjs'});
const React=require('react'),server=require('react-dom/server'),C=require(require('path').resolve('.backups/_rock_controls.cjs')).default,P=require(require('path').resolve('.backups/_rock_params.cjs')),S=require(require('path').resolve('.backups/_rock_sizing.cjs')),G=require(require('path').resolve('.backups/_rock_proxy.cjs'));
const html=server.renderToStaticMarkup(React.createElement(C,{params:P.defaultParams(),onChange:()=>{},onGenerate:()=>{},onExport:()=>{},exportPrefix:{custom:'test',defaultPrefix:'pnw_rock_granite_boulder_medium',prefix:'test'},onExportPrefixChange:()=>{}}));
for(const label of ['Small','Medium','Large','Massive','Auto-sink','Reset to default'])assert(html.includes(label),label);
let n=0;for(const size of S.ROCK_SIZES)for(const shape of P.SHAPES)for(const overhang of [0,.5,1]){
 const p=S.applyRockSize({...P.defaultParams(),shape,overhang,seed:321},size),g=G.buildProxyRock(p),b=g.geometry.boundingBox;assert(Math.abs(b.min.y-p.bury_depth)<1e-5);assert(b.max.y>0,'whole rock must not be submerged');assert(g.geometry.attributes.position.count>0);g.geometry.dispose();g.material.dispose();n++;
}
console.log('PASS server-rendered size/auto/reset controls and '+n+' actual CPU preview geometry grounding tests; no app or Blender launched');
