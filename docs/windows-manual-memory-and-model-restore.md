# Windows 按需运行与模型恢复

适用于希望 Personal Memory 平时退出、需要时才手动录音或离线转写的部署。软件、用户资料、语音模型分别存放。模型可以单独移除和重新下载。

## 设为手动运行

1. 在新部署中，使用 `scripts/install-service.ps1 -SkipScheduledTask` 安装核心文件，省略 `-StartNow`。现行 `scripts/install-tray.ps1` 会注册登录启动。需要手动模式时，使用安装目录里的 `scripts/launch-tray.vbs` 打开托盘。
2. 从已有部署切换时，在托盘先停止录音和电脑操作记录，再退出托盘。检查当前用户的 Windows 启动项与任务计划程序。停用属于该安装的 `PersonalMemoryTray` 登录项，以及存在时的 `PersonalMemory-Capture-Guardian`、`PersonalMemory-Tray-Watchdog` 或旧 `Personal Memory Tray` 任务。确认安装根路径和任务动作后再改，其他应用的启动项独立处理。
3. 使用时手动打开托盘，按需选择“开始录音”或“开始记录电脑操作”。结束时先停止对应功能，再退出托盘。检查实际安装目录对应的录音、转写、托盘和电源监控进程已退出。电源策略辅助程序适用于配置了电源策略的设备，按需使用安装目录的启动器。设备重启后的自动启动状态需在该设备验收。

## 下载模型并重建离线转写

| 用途 | 下载来源 | 文件完整性 |
| --- | --- | --- |
| Whisper Small，CTranslate2 CPU INT8 | [Systran/faster-whisper-small](https://huggingface.co/Systran/faster-whisper-small) | `model.bin`、`config.json`、`tokenizer.json`、`vocabulary.txt` |
| Qwen3-ASR 0.6B | [Hugging Face](https://huggingface.co/Qwen/Qwen3-ASR-0.6B) · [ModelScope](https://modelscope.cn/models/Qwen/Qwen3-ASR-0.6B) | 权重 `model.safetensors`、配置及分词器 |
| Qwen3-ASR 1.7B | [Hugging Face](https://huggingface.co/Qwen/Qwen3-ASR-1.7B) · [ModelScope](https://modelscope.cn/models/Qwen/Qwen3-ASR-1.7B) | 两个 `.safetensors` 分片、`model.safetensors.index.json`、配置及分词器 |

使用用户指定的本地模型目录，安装 [Hugging Face CLI](https://huggingface.co/docs/huggingface_hub/guides/cli) 后，可按需下载。例如在 PowerShell 中执行下列命令，先恢复 Whisper，再选一个 Qwen 模型。可用 `--revision` 固定已验证版本。

```powershell
$modelRoot = Join-Path $env:LOCALAPPDATA 'PersonalMemory\models'
hf download Systran/faster-whisper-small --local-dir (Join-Path $modelRoot 'faster-whisper-small')
# Qwen only, choose one checkpoint for the current deployment:
hf download Qwen/Qwen3-ASR-0.6B --local-dir (Join-Path $modelRoot 'Qwen3-ASR-0.6B')
# hf download Qwen/Qwen3-ASR-1.7B --local-dir (Join-Path $modelRoot 'Qwen3-ASR-1.7B')
```

下载后核对上游文件清单、每个权重的大小和可得的 SHA-256。使用完整快照，把分片、索引、配置与同一版本的分词器放在一起。某些部署会在启动 Qwen 前初始化本地 Whisper 或 VAD，先恢复 Whisper 的完整文件集，再选 Qwen 后端。

Windows 使用 Node.js、pnpm 和含 DirectShow 支持的 [FFmpeg](https://ffmpeg.org/download.html) 采集麦克风。使用独立 Python 环境安装 [CPU 依赖](../requirements-audio.txt) 或 [Qwen 依赖](../requirements-audio-qwen.txt)。Qwen 的 PyTorch 构建按设备选择，参考 [PyTorch 安装](https://pytorch.org/get-started/locally/) 和 [Intel XPU 验收说明](intel-xpu-validation.md)。设备检查分别使用 `torch.cuda.is_available()` 或 `torch.xpu.is_available()`。CPU 默认可选 Whisper INT8，两线程。

从 [示例配置](../ambient-audio.config.example.json) 复制需要的字段到实际安装目录，核对麦克风名称、FFmpeg 路径、Python 路径、模型目录和输出目录。不同版本的工作程序可能对 Qwen 与 CPU 回退使用不同的配置字段，按仓库的 [环境录音说明](ambient-audio.md) 与实际部署版本填写。保持离线推理。

## 验收与清理

- 用短样本确认文字输出落盘、设备与后端符合配置、静音没有生成空白日稿。再确认退出后相应进程都结束。成功读回文字后按配置处理临时录音，失败和待审录音留作复核。
- 释放本机磁盘时，先停止本工具相关进程，按配置和下载清单核实实际模型目录，再清理可重下载的权重及配套下载文件。保存模型来源、版本、校验值和重建说明。个人词表、录音、转写、配置、凭据和下载权重均保存在用户自己的环境。
- 可选说话人区分、摘要与对应模型来源见 [本地说话人和摘要](local-speakers-summary.md)。多个软件共用的模型缓存需要先确认依赖。
