# 按需录音、本地说话人区分与摘要

托盘随登录启动，电脑操作记录和录音均默认暂停。右键 **开始记录电脑操作** 才启动操作记录服务；**开始录音** 才启动音频采集、Qwen ASR 及摘要调度，两者独立。**停止记录电脑操作** 结束操作采集及本机接收服务，**停止录音并释放模型** 停止麦克风、结束整棵 Python 子进程树、取消摘要并卸载本轮摘要模型。未完成的音频、摘要队列保留到下次主动开启。重启托盘/电脑后重新回到关闭状态。闲置仅保留少量内存的托盘，不能称整台电脑零资源。

已主动开始的录音会话仍遵守本设备原有夜间、供电与节能设置：自动策略暂停时释放模型，但保留轻量策略检查，以便条件恢复后继续该会话。用户手动停止会退出音频工作进程；夜间结束或恢复供电不会代替用户再次点击“开始录音”。没有显式启用 `powerPolicy` 的台式机不依赖电池/电源监测文件。

## 全部本地

- 转写：原有 Qwen3-ASR-1.7B，NVIDIA 设备固定 `device: "cuda"` 且 `fallbackToCpu: false`；NVIDIA 不可用就保留音频并提示重试，不用集显或 CPU 代替。显示器由集显输出不改变 CUDA 模型设备；加载时还校验实际模型设备。
- 说话人：sherpa-onnx 1.12.40，pyannote segmentation 3.0 + 3D-Speaker CAM++ ONNX，两个 CPU 线程做轻量分段/声纹向量提取；无云端请求。是给文字标注谁在何时说话，不是把混合声音还原成多份独立音轨。重叠、过短或未覆盖区间标注待确认，保留原语音区间。
- 匿名 speaker_1/2 标签在同一 `speakerScope` 内尝试连续对应；跨录音会话、进程重启、缓存淘汰后不可对应，不识别真实身份。最多保留四个会话、每会话16个向量，仅在内存，不上传或落盘声纹。
- 摘要：Ollama 本地 Qwen3-4B Q4_K_M（本机别名 `personal-memory-summary:4b`），只连接 `127.0.0.1:11434`，禁止 cloud 模型名，运行时不自动下载。要求完整 GPU 驻留（`/api/ps` 实测至少95%显存占比）后才生成；显存不足则保留原文稍后重试，避免隐式 CPU 摘要。每次生成后卸载该模型。音频预处理/调度仍需要少量 CPU，不能完全为零。
- 转写成功即保存原文，摘要异步运行，不阻塞下一分钟录音。摘要失败不删除/覆盖原文。
- 转写时才首次加载模型。静音不触发 ASR、说话人推理或摘要文档。

## 部署

保留原 Qwen 环境和实际麦克风路径，安装增量：

```powershell
& $qwenPython -m pip install --index-url https://pypi.tuna.tsinghua.edu.cn/simple -r requirements-audio-speakers.txt
& $qwenPython scripts/download-speaker-models.py $speakerModelDirectory
```

下载器禁用环境代理，国内镜像直连，并验证固定 SHA256；模型约34 MB。模型来源/许可：

- [sherpa-onnx 官方示例与模型](https://github.com/k2-fsa/sherpa-onnx/blob/master/python-api-examples/offline-speaker-diarization.py)
- [pyannote ONNX 国内镜像](https://modelscope.cn/models/pengzhendong/sherpa-onnx-pyannote-segmentation-3-0)，上游 pyannote segmentation-3.0，MIT。
- [3D-Speaker](https://github.com/modelscope/3D-Speaker)，CAM++，Apache-2.0；[国内 ONNX 分发](https://github.com/spacemit-com/model_zoo_voiceprint)。只下载模型、不把权重打进公共源码。

在已有配置内合并（不要覆盖其他设备路径、夜间/能耗策略）：

```json
{
  "startPaused": true,
  "transcription": {
    "device": "cuda",
    "fallbackToCpu": false,
    "diarization": {
      "enabled": true,
      "segmentationModel": "C:/Models/speakers/segmentation.onnx",
      "embeddingModel": "C:/Models/speakers/embedding.onnx",
      "clusterThreshold": 0.5,
      "matchThreshold": 0.6
    },
    "summary": {"enabled": true, "model": "personal-memory-summary:4b"}
  }
}
```

更新 `src/ambient-{audio,transcription,summary}.mjs`、`scripts/{tray.ps1,transcribe-ambient.py,qwen-ambient.py,speaker-ambient.py}` 后重启托盘。使用本机现有 Ollama；该服务未运行时仅摘要报错重试，不切到外部 API。

摘要权重可从 [Qwen 官方 ModelScope GGUF](https://modelscope.cn/models/Qwen/Qwen3-4B-GGUF) 国内直连下载 `Qwen3-4B-Q4_K_M.gguf`（2,497,280,256 bytes，SHA256 `7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5`）。将 `summary.Modelfile.example` 放在权重旁边，执行 `ollama create personal-memory-summary:4b -f summary.Modelfile.example`。示例为摘要关闭思考模式，并明确保留 system 消息，避免旧模板遗漏摘要规则。不要仅凭 `/api/tags` 判定模型可用：权重可能已缺失，必须实际生成验收。其他设备仍需自测显存，不覆盖已有模型别名。

## 输出与验收

沿用 `transcription.outputDir`（可位于 OneDrive）。原分钟 JSON 和每日 TXT 增加说话人/范围，已有文本不改写身份。摘要独立放 `摘要/YYYY-MM-DD/HH-00-1.md` 或 `HH-30-1.md`，旁边 JSON 记录来源、模型、源内容哈希。首段语音后约1–2分钟调度，连续语音最多约10分钟刷新一次，按半小时分组；密集内容分多个小摘要，不截掉整批尾部原文。模型速度和排队会影响延迟。停止期间不为补摘要加载模型，下次手动开始再续跑。

摘要是自动提炼，原文优先。不自动猜名字/行动责任人/截止日期；词表不用于硬改。原始录音仍仅作临时缓存，带说话人文字保存读回后才删除；失败则保留。已删除音频的历史转写不能追溯补声纹标签。

验收分别检查：本地合成双人 A-B-A 保持标签、真实文字落盘、摘要本地 GPU、静音无文档、停止后无 Python/FFmpeg/摘要模型、托盘重启仍默认关闭；OneDrive 本地读回、云端到达和另一台设备运行分别确认。公共 GitHub 只提交通用源码、测试和文档，不能加入录音/转写/摘要/词表/真实配置/声纹。
