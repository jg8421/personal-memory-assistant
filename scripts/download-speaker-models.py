"""Download pinned ONNX models over DIRECT domestic mirrors, no credentials."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import requests

MODELS = [
    ('segmentation.onnx',
     'https://modelscope.cn/models/pengzhendong/sherpa-onnx-pyannote-segmentation-3-0/resolve/master/model.onnx',
     '220ad67ca923bef2fa91f2390c786097bf305bceb5e261d4af67b38e938e1079'),
    ('embedding.onnx',
     'https://archive.spacemit.com/spacemit-ai/model_zoo/vp/campplus/3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx',
     'f682b514c05d947ee3fa91cd6ec6c5c7543479a128373fa29b1faedccd21fd11'),
]

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('directory', type=Path)
    args=parser.parse_args()
    args.directory.mkdir(parents=True, exist_ok=True)
    session=requests.Session()
    session.trust_env=False
    manifest=[]
    for name, url, expected in MODELS:
        target=args.directory/name
        if not target.is_file() or hashlib.sha256(target.read_bytes()).hexdigest()!=expected:
            response=session.get(url, timeout=120)
            response.raise_for_status()
            if hashlib.sha256(response.content).hexdigest()!=expected:
                raise RuntimeError('Model checksum mismatch: '+name)
            temporary=target.with_suffix('.tmp')
            temporary.write_bytes(response.content)
            os.replace(temporary,target)
        manifest.append(dict(file=name, url=url, sha256=expected, bytes=target.stat().st_size))
    temp=args.directory/'manifest.json.tmp'
    temp.write_text(json.dumps(manifest,indent=2)+'\n',encoding='utf-8')
    os.replace(temp,args.directory/'manifest.json')
    print('Verified two local speaker models; no proxy or audio upload.')

if __name__=='__main__':main()
