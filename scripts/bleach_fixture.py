import sys,json,base64,io
from PIL import Image
d=json.load(sys.stdin);o={}
for k,v in d.items():
    im=Image.open(io.BytesIO(base64.b64decode(v.split(',')[1]))).convert('RGB')
    g=im.convert('L').convert('RGB')
    m=Image.blend(im,g,0.64)
    m=Image.blend(m,Image.new('RGB',im.size,(206,200,188)),0.28)
    bio=io.BytesIO();m.save(bio,'PNG');o[k]='data:image/png;base64,'+base64.b64encode(bio.getvalue()).decode()
print(json.dumps(o))
