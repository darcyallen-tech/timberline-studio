from huggingface_hub import snapshot_download
import os
d = os.path.dirname(os.path.abspath(__file__))
p = snapshot_download('stable-diffusion-v1-5/stable-diffusion-v1-5', local_dir=os.path.join(d, 'models', 'sd15'),
    allow_patterns=['model_index.json', 'scheduler/*', 'tokenizer/*', 'text_encoder/config.json', 'text_encoder/model.fp16.safetensors',
                    'unet/config.json', 'unet/diffusion_pytorch_model.fp16.safetensors', 'vae/config.json', 'vae/diffusion_pytorch_model.fp16.safetensors', 'feature_extractor/*'])
print('sd15', p, flush=True)
p = snapshot_download('stable-diffusion-v1-5/stable-diffusion-inpainting', local_dir=os.path.join(d, 'models', 'sd15-inpaint'),
    allow_patterns=['model_index.json', 'scheduler/*', 'tokenizer/*', 'text_encoder/config.json', 'text_encoder/model.fp16.safetensors',
                    'unet/config.json', 'unet/diffusion_pytorch_model.fp16.safetensors', 'vae/config.json', 'vae/diffusion_pytorch_model.fp16.safetensors', 'feature_extractor/*'])
print('inpaint', p, flush=True)
p = snapshot_download('latent-consistency/lcm-lora-sdv1-5', local_dir=os.path.join(d, 'models', 'lcm-lora-sdv1-5'))
print('lcm', p, 'DONE', flush=True)
