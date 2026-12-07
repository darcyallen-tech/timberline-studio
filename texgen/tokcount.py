from transformers import CLIPTokenizer
t = CLIPTokenizer.from_pretrained(r'models\sd15\tokenizer')
cam = 'seamless tileable texture, top-down orthographic view, flat even lighting, no shadows, high detail, sharp focus, photographic texture'
neg = 'perspective, horizon, sky, vanishing point, depth of field, blur, shadows, harsh light, specular highlights, vignette, border, frame, text, watermark, logo, signature, people, objects, centered composition, seam, lowres, jpeg artifacts'
P = {'ground': ('dark forest soil, humus, scattered conifer needles, small twigs', ''), 'sand': ('fine beach sand, pale grey tan, small shell fragments, faint wind ripples, uniform distribution', 'water, footprints'),
 'cobble': ('rounded granite cobblestones, grey and brown, tight joints', ''), 'bark': ('douglas fir bark, deep vertical furrows, thick corky ridges, reddish brown', 'tree trunk, branch, leaves'),
 'rock': ('grey granite rock surface, speckled feldspar, fine cracks, lichen patches', 'moss'), 'moss': ('thick green sphagnum moss, cushion moss, damp forest floor', 'flowers')}
n = lambda s: len(t(s).input_ids) - 2
for k, (s, x) in P.items():
    print(k, 'prompt', n(s + ', ' + cam), 'neg', n(neg + (', ' + x if x else '')))
