"""Exact CPU-only tokenizer verification. Run after node scripts/test-surface-forms.cjs."""
from pathlib import Path
import json
from transformers import CLIPTokenizer
from tokenizers import Tokenizer
root=Path(__file__).resolve().parents[1]
rows=json.loads((root/'.backups/surface_forms_tests/token_cases.json').read_text())
clip=CLIPTokenizer.from_pretrained(str(root/'texgen/models/sd15/tokenizer'),local_files_only=True)
klein=Tokenizer.from_file(str(root/'texgen/models/flux2-klein-4b/tokenizer/tokenizer.json'))
max_sd=max_kl=0
for i,r in enumerate(rows):
 n=len(klein.encode(r['text'],add_special_tokens=False).ids) if r['klein'] else len(clip(r['text'],add_special_tokens=False)['input_ids'])
 if r['klein']:
  max_kl=max(max_kl,n);assert n<=512,(i,n)
 else:
  max_sd=max(max_sd,n);assert n<=75,(i,n,r['text']);assert n<=r['n'],(i,n,r['n'],r['text'])
result={'cases':len(rows),'sdMax':max_sd,'kleinMax':max_kl}
(root/'.backups/surface_forms_tests/token_result.json').write_text(json.dumps(result))
print('PASS exact local tokenizers:',result,'(no diffusion pipeline loaded)')
