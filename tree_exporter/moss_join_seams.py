"""Seam guards for real welded band boundaries; NumPy only, no Blender."""
import numpy as np
FOOT=[(a/8.,b/8.) for a in (-3,-1,1,3) for b in (-3,-1,1,3)]
def sample(img,uv):
 h,w=img.shape[:2];x=np.mod(uv[:,0],1)*w-.5;y=(1-np.mod(uv[:,1],1))*h-.5
 ix=np.floor(x).astype(int);iy=np.floor(y).astype(int);fx=(x-ix)[:,None];fy=(y-iy)[:,None]
 return img[iy%h,ix%w]*(1-fx)*(1-fy)+img[iy%h,(ix+1)%w]*fx*(1-fy)+img[(iy+1)%h,ix%w]*(1-fx)*fy+img[(iy+1)%h,(ix+1)%w]*fx*fy

def boundary_spec(faces,mat,uv,verts,band_faces,band_uv,z_floor):
 band=set(band_faces);edge={}
 for fi,ids in enumerate(faces):
  if mat[fi]!=0 and fi not in band:continue
  uvs=band_uv[fi] if fi in band else uv[fi]
  for a,b,ua,ub in zip(ids,list(ids[1:])+[ids[0]],uvs,list(uvs[1:])+[uvs[0]]):
   key=tuple(sorted((a,b)));edge.setdefault(key,[]).append((fi in band,{a:ua,b:ub}))
 out={}
 for key,adj in edge.items():
  if not any(x[0] for x in adj) or not any(not x[0] for x in adj) or min(verts[i][2] for i in key)<=z_floor:continue
  if len(adj)!=2:raise ValueError('Non-manifold band boundary: '+str(key))
  b=next(x[1] for x in adj if x[0]);k=next(x[1] for x in adj if not x[0]);a,c=key
  out[key]={'band_uv':np.asarray([b[a],b[c]],float),'bark_uv':np.asarray([k[a],k[c]],float)}
 return out

def edge_map(s,res):
 P=s['band_uv']*res-.5;delta=P[1]-P[0];den=float(delta@delta)
 if den<1e-12:raise ValueError('Collapsed boundary UV')
 J=np.outer(s['bark_uv'][1]-s['bark_uv'][0],delta)/den
 return P,delta,den,J

def repair(tex,bark,spec,res,width=6.):
 # Closest-boundary ownership prevents averaging unrelated UV islands in the padding.
 distance=np.full((res,res),np.inf);refuv=np.zeros((res,res,2));jac=np.zeros((res,res,2,2))
 for s in spec.values():
  P,d,den,J=edge_map(s,res);lo=np.maximum(np.floor(P.min(0)-width).astype(int),0);hi=np.minimum(np.ceil(P.max(0)+width).astype(int),res-1)
  if np.any(lo>hi):continue
  X,Y=np.meshgrid(np.arange(lo[0],hi[0]+1),np.arange(lo[1],hi[1]+1));Q=np.stack([X,Y],-1);t=((Q-P[0])@d)/den
  near=P[0]+np.clip(t,0,1)[...,None]*d;dist=np.linalg.norm(Q-near,axis=-1);rows=res-1-Y;cols=X
  choose=(dist<width)&(dist<distance[rows,cols]);rr=rows[choose];cc=cols[choose]
  distance[rr,cc]=dist[choose];refuv[rr,cc]=s['bark_uv'][0]+t[choose,None]*(s['bark_uv'][1]-s['bark_uv'][0]);jac[rr,cc]=J
 rr,cc=np.where(np.isfinite(distance));uv=refuv[rr,cc];J=jac[rr,cc];dist=distance[rr,cc]
 # At least two pixels of pure reference bark: bilinear seam reads never contain moss.
 t=np.clip((dist-2.)/(width-2.),0,1);fade=t*t*(3-2*t)
 for key,source in [('alb','alb'),('nrm','nrm'),('mga','mga'),('live_bark','_live_alb')]:
  if key not in tex:continue
  src=bark.get(source,bark['alb'])[:,:,:3];values=sum(sample(src,uv+np.einsum('nij,j->ni',J,o)) for o in FOOT)/len(FOOT)
  old=tex[key][rr,cc,:3];tex[key][rr,cc,:3]=old*fade[:,None]+values*(1-fade[:,None])
 if 'mask' in tex:tex['mask'][rr,cc]*=fade
 if 'live_moss' in tex:tex['live_moss'][rr,cc,3]*=fade
 return {'guard_pixels':len(rr),'guard_width_px':width,'boundary_edges':len(spec)}

def reference(bark,p_b,p_k,s,res):
 # GPU bilinear reconstruction of the adjacent bark projected into this atlas.
 _,_,_,J=edge_map(s,res);P=p_b*res-.5;origin=np.floor(P);f=P-origin;result=np.zeros((len(P),3))
 for dx,dy in ((0,0),(1,0),(0,1),(1,1)):
  delta=origin+np.array([dx,dy])-P;centre=p_k+delta@J.T
  value=sum(sample(bark,centre+J@np.array(o)) for o in FOOT)/len(FOOT)
  w=(f[:,0] if dx else 1-f[:,0])*(f[:,1] if dy else 1-f[:,1]);result+=value*w[:,None]
 return result
