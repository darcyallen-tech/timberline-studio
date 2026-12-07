// Run from the Timberline project root. Test bundles and fixtures stay in .backups.
const S=require(require('path').resolve('.backups/_rock_sizing.cjs')),P=require(require('path').resolve('.backups/_rock_params.cjs')),assert=require('node:assert/strict');let n=0;
for(const size of S.ROCK_SIZES)for(const shape of P.SHAPES)for(const variation of [0,.15,.35])for(let seed=0;seed<300;seed++){
 let q=S.applyRockSize({...P.defaultParams(),seed,shape,size_variation:variation},size);
 assert.equal(S.inferredRockSize(q),size);assert.deepEqual(q,S.resolveRockSizing(q));assert.deepEqual(q,JSON.parse(JSON.stringify(q)));n++;
}
console.log('PASS '+n+' category-bound / determinism tests at 0%,15%,35% variation');
const fs=require('fs'),vm=require('vm'),ts=require('typescript'),path=require('path');const source=fs.readFileSync('electron/main.cjs','utf8'),ast=ts.createSourceFile('main.cjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS),fn={};for(const node of ast.statements)if(ts.isFunctionDeclaration(node))fn[node.name.text]=node.getText(ast);
const base=path.resolve('.backups/fake_rocks'),c1=path.join(base,'coastal'),c2=path.join(base,'inland');const prefix='pnw_rock_granite_boulder_medium';
const ctx={Set,RegExp,String,Number,Math,path,readAssetExportName:async(d,n)=>d===c2?prefix+'_24':null,fsp:{readdir:async(p,opts)=>p===base?['coastal','inland'].map(name=>({name,isDirectory:()=>true})):p===path.join(c1,'exports')?[prefix+'_01']:p===path.join(c2,'exports')?[prefix+'_19']:p===path.join(c2,'library')?[{name:'retired',isDirectory:()=>true}]:[]}};vm.createContext(ctx);vm.runInContext([fn.escRe,fn.nextExportName].join('\n'),ctx);
(async()=>{assert.equal(await ctx.nextExportName(c1,prefix),prefix+'_25');assert.equal(await ctx.nextExportName(c1,prefix,new Set([prefix+'_31'])),prefix+'_32');console.log('PASS sibling collections and deleted-pack assignment/reservation collision tests');})();
