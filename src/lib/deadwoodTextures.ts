import * as THREE from 'three';
import {snagTrunkLength,type DeadwoodParams} from '../../shared/deadwood.mjs';
import type {TextureSetInfo} from '../types/api';
import {loadTextureFile} from './loadPbrMaps';
// Both the Three preview and FBX use these exact baked pixels. Source/library maps are never changed.
async function imageFor(set:TextureSetInfo|undefined):Promise<CanvasImageSource> {
 if(!set?.albPath)throw Error('Choose an available albedo texture');
 const tex=await loadTextureFile(window.rockStudio,set.albPath,THREE.SRGBColorSpace);
 if(!tex)throw Error('Could not read '+set.name);const im=tex.image as {data?:Uint8Array;width:number;height:number};
 if(im.data){const c=document.createElement('canvas');c.width=im.width;c.height=im.height;c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(im.data),im.width,im.height),0,0);tex.dispose();return c}
 tex.dispose();return tex.image as CanvasImageSource;
}
export async function deadwoodTextures(p:DeadwoodParams,sets:TextureSetInfo[]):Promise<Record<string,string>> {
 const bark=await imageFor(sets.find(s=>s.id===p.barkId)),wood=await imageFor(sets.find(s=>s.id===p.woodId));
 const moss=p.mossEnabled?await imageFor(sets.find(s=>s.id===p.mossId)):null;
 const out:Record<string,string>={},N=1024;
 const make=()=>{const c=document.createElement('canvas');c.width=c.height=N;return c};
 const mc=make(),mx=mc.getContext('2d')!;if(moss)mx.drawImage(moss,0,0,N,N);const mp=mx.getImageData(0,0,N,N).data;
 for(const key of ['bark','wood']) {
  const c=make(),ctx=c.getContext('2d')!;
  if(key==='bark'){
   const C=Math.PI*p.diameter/p.barkTile,L=(p.mode==='log'?p.length:p.mode==='snag'?snagTrunkLength(p):p.height)/p.barkTile;
   // One atlas, physical bark repetition inside it; full UV domain retains a non-repeating moss mask.
   const t=make(),tc=t.getContext('2d')!;tc.drawImage(bark,0,0,N,N);
   for(let y=-N/Math.max(0.1,L);y<N;y+=N/Math.max(0.1,L))for(let x=0;x<N;x+=N/Math.max(0.1,C))ctx.drawImage(t,x,y,N/Math.max(0.1,C),N/Math.max(0.1,L));
  }else ctx.drawImage(wood,0,0,N,N); // centred end grain, once per cut face, never tiled
  const im=ctx.getImageData(0,0,N,N),d=im.data,tint=[1,3,5].map(i=>parseInt(p.woodTint.slice(i,i+2),16)/255);
  for(let y=0;y<N;y++)for(let x=0;x<N;x++){
   const i=(y*N+x)*4,u=x/(N-1),v=1-y/(N-1);
   if(key==='wood') {const gray=d[i]*0.2126+d[i+1]*0.7152+d[i+2]*0.0722;for(let k=0;k<3;k++)d[i+k]=Math.min(255,Math.max(0,(gray+(d[i+k]-gray)*p.woodSaturation)*p.woodBrightness*tint[k]))}
   if(p.bleach>0){const g=d[i]*0.2126+d[i+1]*0.7152+d[i+2]*0.0722,b=p.bleach,silver=[206,200,188];for(let k=0;k<3;k++)d[i+k]=Math.min(255,Math.max(0,(d[i+k]*(1-0.8*b)+g*0.8*b)*(1-0.35*b)+silver[k]*0.35*b))} // sun-bleached/weathered grey, before optional moss
   // 0.1.83 optional bark sloughing on snags: patches where the bark has fallen away to silver-grey weathered wood.
   if(key==='bark'&&p.mode==='snag'&&p.barkSlough>0){const ph=(p.seed*.61803398875)%(Math.PI*2),th=u*Math.PI*2,patch=(Math.sin(th*2+ph)+Math.cos(v*17-ph*.7)+Math.sin(th*4+v*9+ph)+0.6*Math.sin(th*9-v*31+ph*2)+0.35*Math.sin(th*23+v*57+ph*3))/7.7+.5,a=Math.max(0,Math.min(1,(p.barkSlough*0.75+0.05-patch)*6));
    // bare wood: silver-grey with fine checks running along the grain (around = u, along = v), not across it
    if(a>0){const g=d[i]*0.2126+d[i+1]*0.7152+d[i+2]*0.0722,streak=0.9+0.06*Math.sin(th*140+Math.sin(v*23+ph)*3)+0.04*Math.sin(th*47-v*5),silver=[192,186,174];for(let k=0;k<3;k++)d[i+k]=d[i+k]*(1-a)+silver[k]*(0.82+0.18*g/255)*streak*a}}
   if(moss){
    const coverage=key==='wood'?p.mossWood:p.mossBark;
    const phase=(p.seed*.61803398875)%(Math.PI*2),theta=u*Math.PI*2;
    const patch=(Math.sin(theta*3+phase)+Math.cos(v*23-phase*.3)+Math.sin(theta*5+v*13))/6+.5;
    const region=key==='wood'?Math.min(1,Math.hypot(u-0.5,v-0.5)*2):p.mode==='log'?Math.max(0,Math.sin(u*Math.PI*2)):Math.max(0,1-v);
    const a=(coverage===0?0:Math.max(0,Math.min(1,(coverage*region-patch+0.12)*6)))*(mp[i+3]/255);
    for(let k=0;k<3;k++)d[i+k]=d[i+k]*(1-a)+mp[i+k]*a;
   }
  }
  ctx.putImageData(im,0,0);out[key]=c.toDataURL('image/png');
 }
 if(p.hollow)out.rot=rotTexture(p,wood,moss?mp:null);
 return out;
}
// Punky brown-rot for the bore wall and mouth rims: dark, soft, fibrous streaks along the bore with cubical cracking that
// grows with Rot amount. Derived from the chosen cut-wood texture and tinted exactly like the end grain. Moss (only when the
// moss layer is on) creeps a short way into the opening (v=0 is the mouth). Seeded; repeats seamlessly around the bore.
function rotTexture(p:DeadwoodParams,wood:CanvasImageSource,mp:Uint8ClampedArray|null):string {
 const N=1024,c=document.createElement('canvas');c.width=c.height=N;const ctx=c.getContext('2d')!;ctx.drawImage(wood,0,0,N,N);
 const im=ctx.getImageData(0,0,N,N),d=im.data,src=new Uint8ClampedArray(d),tint=[1,3,5].map(i=>parseInt(p.woodTint.slice(i,i+2),16)/255),rot=p.rotAmount;
 const L=p.mode==='log'?p.length:p.height,boreLen=p.mode==='log'&&p.hollowEnds==='both'?L/2:L*p.hollowDepth,circ=Math.PI*p.diameter*p.hollowAmount;
 const hash=(x:number,y:number,k:number)=>{const h=Math.sin(x*127.1+y*311.7+k*74.7+p.seed*0.0013)*43758.5453;return h-Math.floor(h)};
 // Value noise, periodic in u (cells around the bore) so the seam at u=0/1 is invisible.
 const noise=(u:number,v:number,cu:number,cv:number,k:number)=>{const x=u*cu,y=v*cv,ix=Math.floor(x),iy=Math.floor(y),fx=x-ix,fy=y-iy,sx=fx*fx*(3-2*fx),sy=fy*fy*(3-2*fy),w=(i:number)=>((i%cu)+cu)%cu;
  const a=hash(w(ix),iy,k),b=hash(w(ix+1),iy,k),cc=hash(w(ix),iy+1,k),dd=hash(w(ix+1),iy+1,k);return a+(b-a)*sx+(cc-a)*sy+(a-b-cc+dd)*sx*sy};
 const fu=Math.max(8,Math.round(circ*60)),fv=Math.max(2,Math.round(boreLen*4)),cu=Math.max(3,Math.round(circ*6)),cv=Math.max(2,Math.round(boreLen*3.5)),sound=[150,112,78],punk=[58,38,25];
 // Brown-rot checking: irregular blocky cells (jittered-grid Voronoi edges), longer along the grain, with broken, uneven cracks.
 const cell=(u:number,v:number)=>{const x=u*cu,y=v*cv,ix=Math.floor(x),iy=Math.floor(y);let f1=9,f2=9;for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){const cx=ix+dx,cy=iy+dy,w=((cx%cu)+cu)%cu,px=cx+0.15+0.7*hash(w,cy,7),py=cy+0.15+0.7*hash(w,cy,8),ddx=x-px,ddy=(y-py)*1.25,dd=Math.sqrt(ddx*ddx+ddy*ddy);if(dd<f1){f2=f1;f1=dd}else if(dd<f2)f2=dd}return f2-f1};
 for(let y=0;y<N;y++)for(let x=0;x<N;x++){
  const i=(y*N+x)*4,u=x/N,v=1-y/(N-1);
  // fibrous streaks: fine across the bore, long along it, plus thin dark fibre lines
  const fib=0.55*noise(u,v,fu,fv,1)+0.3*noise(u,v,fu*2,fv*2,2)+0.15*noise(u,v,fu*4,fv,9),line=Math.max(0,1-Math.abs(noise(u,v,fu*3,fv*0.5+1,10)-0.5)*22)*0.35;
  const wu=u+0.04*(noise(u,v,cu*2,cv*2,3)-0.5),wv=v+0.06*(noise(u,v,cu*2,cv*2,4)-0.5),width=0.05+0.07*noise(u,v,cu*3,cv*3,11),show=Math.max(0,Math.min(1,(noise(u,v,cu*2,cv*2,12)-0.25)*3));
  const crack=Math.max(0,1-cell(((wu%1)+1)%1,wv)/width)*show*rot;
  const blot=noise(u,v,Math.max(2,Math.round(circ*3)),Math.max(1,Math.round(boreLen*2)),5),g=(src[i]*0.2126+src[i+1]*0.7152+src[i+2]*0.0722)/255;
  const decay=Math.min(1,0.25+0.75*rot*(0.5+0.5*blot)),shade=(0.88+0.12*g)*(0.7+0.6*fib)*(1-line*(0.4+0.6*rot))*(1-0.7*crack)*(1-0.25*Math.max(0,1-v/0.08)*rot);
  for(let k=0;k<3;k++){const base=sound[k]*(1-decay)+punk[k]*decay;d[i+k]=base*shade}
  const gray=d[i]*0.2126+d[i+1]*0.7152+d[i+2]*0.0722;for(let k=0;k<3;k++)d[i+k]=Math.min(255,Math.max(0,(gray+(d[i+k]-gray)*p.woodSaturation)*p.woodBrightness*tint[k]));d[i+3]=255;
  if(mp){const coverage=Math.max(p.mossWood,p.mossBark*0.6),region=Math.max(0,1-v/0.3),patch=noise(u,v,cu*2,cv*2,6)*0.8+0.1,a=coverage===0?0:Math.max(0,Math.min(1,(coverage*region*1.3-patch+0.12)*6))*(mp[i+3]/255);for(let k=0;k<3;k++)d[i+k]=d[i+k]*(1-a)+mp[i+k]*a}
 }
 ctx.putImageData(im,0,0);return c.toDataURL('image/png');
}
