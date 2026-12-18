import numpy as np, nibabel as nib, gzip, base64, json, os
from nilearn import datasets
from scipy import ndimage as ndi
d=os.path.dirname(datasets.__file__)+'/data/'
t1=datasets.load_mni152_template(resolution=1)
A=t1.affine; T=t1.get_fdata().astype(np.float32)
M=datasets.load_mni152_brain_mask(resolution=1).get_fdata()>0.5
gm=nib.load(d+'mni_icbm152_gm_tal_nlin_sym_09a_converted.nii.gz'); wm=nib.load(d+'mni_icbm152_wm_tal_nlin_sym_09a_converted.nii.gz')
print(gm.shape, gm.affine[:3,3], A[:3,3])
from nilearn.image import resample_to_img
G=resample_to_img(gm,t1).get_fdata().astype(np.float32); W=resample_to_img(wm,t1).get_fdata().astype(np.float32)
G*=M; W*=M
tissue=np.clip(G+W,0,1)
# coords in mm
ii,jj,kk=np.meshgrid(np.arange(T.shape[0]),np.arange(T.shape[1]),np.arange(T.shape[2]),indexing='ij')
X=ii*A[0,0]+A[0,3]; Y=jj*A[1,1]+A[1,3]; Z=kk*A[2,2]+A[2,3]
L=np.zeros(T.shape,np.uint8)
def ell(c,r): return ((X-c[0])/r[0])**2+((Y-c[1])/r[1])**2+((Z-c[2])/r[2])**2<1
def tube(pts,rad):
    pts=np.array(pts,float); from scipy.interpolate import splprep,splev
    tck,_=splprep(pts.T,k=2,s=0); s=np.array(splev(np.linspace(0,1,80),tck)).T
    m=np.zeros(T.shape,bool)
    for p in s: m|=((X-p[0])**2+(Y-p[1])**2+(Z-p[2])**2)<rad**2
    return m
# priority: later overwrites
regions=[
 (8,'pfc', ell((0,50,12),(46,18,28)) & (G>0.35)),
 (6,'cbm', ell((0,-60,-36),(48,24,20)) & M & (Z<-18)),
 (7,'v1',  ell((0,-92,4),(16,12,16)) & (G>0.35)),
 (4,'m1',  ell((-36,-22,58),(14,12,12)) & (G>0.35)),
 (2,'broca',ell((-49,18,10),(10,13,11)) & (G>0.35)),
 (1,'wern',ell((-56,-44,14),(9,15,11)) & (G>0.35)),
 (5,'hip', (ell((-27,-22,-14),(7,16,7))|ell((27,-22,-14),(7,16,7))) & (G>0.3)),
 (3,'af',  tube([(-42,14,16),(-38,-12,28),(-40,-36,24),(-46,-50,6)],6) & (W>0.45)),
]
for v,n,m in regions:
    L[m]=v; print(n,int(m.sum()))
# crop
idx=np.argwhere(M); lo=np.maximum(idx.min(0)-3,0); hi=np.minimum(idx.max(0)+4,T.shape)
sl=tuple(slice(a,b) for a,b in zip(lo,hi))
T=T[sl]*M[sl]; tissue=tissue[sl]; L=L[sl]
z=1/1.5
Tz=ndi.zoom(T,z,order=1); Sz=ndi.zoom(tissue,z,order=1); Lz=ndi.zoom(L,z,order=0)
# window T1: robust
v=Tz[Sz>0.5]; lo_,hi_=np.percentile(v,[1,99.5]); Tn=np.clip((Tz-lo_)/(hi_-lo_),0,1)
print('dims',Tz.shape)
def pack(a): # x fastest
    b=np.ascontiguousarray(np.transpose(a,(2,1,0))).tobytes()
    return base64.b64encode(gzip.compress(b,9)).decode()
rg=np.stack([(Tn*255).astype(np.uint8),(Sz*255).clip(0,255).astype(np.uint8)],-1) # (x,y,z,2)
rgb=np.ascontiguousarray(np.transpose(rg,(2,1,0,3))).tobytes()
cent={}
mm0=np.array([lo[0]+A[0,3],lo[1]+A[1,3],lo[2]+A[2,3]])
for v,n,_ in regions:
    p=np.argwhere(Lz==v); 
    if len(p)==0: continue
    cent[int(v)]=(p.mean(0)/np.array(Lz.shape)).tolist()  # normalized 0..1 tex coords
out=dict(dims=list(Tz.shape),vox=1.5,origin_mm=mm0.tolist(),vol=base64.b64encode(gzip.compress(rgb,9)).decode(),lab=pack(Lz),cent=cent)
json.dump(out,open('data.json','w'))
print('size MB',os.path.getsize('data.json')/1e6, cent)
