# AIP 语音输入（流式语音录入）

AIP Chat 的输入框支持语音录入。该能力是从 DSH 的 `@jichong/dsh-voice-stream` 插件**移植到 Ontology** 的：

- 浏览器端：16 kHz 麦克风采集 → 能量 VAD 按停顿切句 → 每句立刻转写 → 单行录音条实时滚动显示 → 停止后整理 → 写回输入框；
- 后端：本地 SenseVoiceSmall（INT8）+ Silero VAD 做识别；
- 停止后的整理（去口头禅、补标点、失败回退）沿用 DSH 插件的同一套 prompt、sanitize 和 fallback 规则。

> 重要：本实现**不调用 DSH 的 `/voice-stream-api` 服务**。它使用同一套本地模型和同一套语音链路，但运行在 Ontology 自己的后端里。

## 入口

### 输入框

`/aip` 页面输入框下方、停止/发送按钮左侧有麦克风按钮：

- 点击：开始/停止录音
- 右键：打开语音设置
- 录音时：显示录音条、计时、音量、实时字幕、停止按钮
- 停止后：先整理，再插入输入框；如果录音期间草稿被改过，会提示「输入框已被修改，转写结果需要手动插入」，并可选择「插入 / 丢弃」

### 设置

右键麦克风可以设置：

- 识别语言：自动 / 中文 / 英文 / 粤语 / 日语 / 韩语
- 停止后用大模型整理（默认开）
- 当前识别引擎
- 当前整理模型

整理开关和语言保存在浏览器 `localStorage`：

```text
aip-voice-stream:polish
aip-voice-stream:language
```

## 本地模型

模型文件复制到：

```text
apps/server/models/voice/
  sensevoice-onnx/
    model.int8.onnx
    tokens.txt
  silero/
    silero_vad.onnx
```

这些文件来自本机 DSH 的 SenseVoice 模型目录（`~/.dsh/speech-to-text/sensevoice/models`），**不入 Git**（`.gitignore` 已忽略），因为约 239 MB。

可以用环境变量覆盖：

```bash
VOICE_SENSEVOICE_DIR=/path/to/voice
VOICE_SENSEVOICE_MODEL=/path/to/model.int8.onnx
VOICE_SENSEVOICE_TOKENS=/path/to/tokens.txt
VOICE_SENSEVOICE_VAD=/path/to/silero_vad.onnx
VOICE_THREADS=2
```

后端依赖：

```json
"sherpa-onnx-node": "^1.13.8"
```

如果没有模型文件，`/api/voice/status` 会返回 `available: false` 和缺失项；此时麦克风点击会打开设置面板显示原因。当前版本不提供模型下载/准备 UI。

## 后端 API

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/voice/status?agentId=...` | 本地识别服务状态、语言列表、整理模型信息 |
| POST | `/api/voice/transcribe` | `{ audioBase64, language }` → `{ text, audioSeconds, inferenceSeconds }` |
| POST | `/api/voice/polish` | `{ text, language, agentId }` → `{ text, provider, model, fallback, changed, elapsedMs }` |
| GET | `/api/voice/polish/info` | 当前整理模型 |

- `transcribe` 仅接受 16 kHz 单声道 PCM16 WAV（浏览器端用同一个 `encodeWave` 生成）。
- 识别队列串行执行；SenseVoice 和 Silero 只加载一次。
- 识别引擎参数与 DSH 本地 SenseVoice 保持一致：`int8`、CPU、`threads=2`、VAD threshold 0.5、minSpeech 0.25 s、minSilence 0.5 s、首段 onset padding 0.3 s。
- 整理模型跟随当前 AIP Agent 的默认模型（例如 `deepseek/deepseek-flash`）；prompt 与 DSH 插件一致。
- 整理失败时回退识别原文，不阻断输入；超长原文（> 8000 字）直接跳过整理。
- 如果模型输出被截断（finish_reason=`length`），整理逻辑会翻倍 token 预算重试一次（最多 8192 tokens），与 DSH 插件一致。

## 前端实现

- 组件：`apps/web/src/components/VoiceStreamInput.vue`
- 浏览器语音链路：`apps/web/src/voiceStream.ts`
- AIP 页面接入：`apps/web/src/pages/AIPPage.vue`
- API 客户端：`apps/web/src/api.ts` 的 `voice` 对象

与 DSH 插件对齐的关键行为：

- 采集：`getUserMedia`（降噪、回声消除、自动增益、单声道）+ AudioContext + ScriptProcessor 2048
- 分段：20 ms 帧能量 VAD；默认 600 ms 静音切句、前卷 300 ms、最短语音 260 ms、强制切段 15 s
- 拼接：中文/日文/韩文直接连接，拉丁文字之间补空格
- 字幕：单行显示，每次新文本到达自动滚到最右端（`scrollLeft = scrollWidth`）
- 录音时窗口失焦、页面隐藏、按 Esc、切换会话/Agent：放弃本次录音
- 停止后整理；失败/回退/冲突处理与 DSH 插件一致
- 插入时使用录音开始时的草稿快照和光标位置；录音期间草稿被改动则不自动覆盖

## 验证

已在本地验证：

- `POST /api/voice/transcribe`：`/tmp/voice-test-canon.wav` 识别为「本体就是给业务世界建一张能推理的地图。」
- `POST /api/voice/polish`：口头禅文本整理为完整句子
- AIP 页面 Playwright + Chrome 假麦克风：
  - 点击麦克风进入 recording
  - 录音条实时出现识别文字
  - 停止后整理并插入输入框
  - 较长字幕自动滚动到末尾
  - 录音期间修改草稿会触发冲突提示和手动插入
  - 右键设置面板展示语言、整理开关和模型
- `npm run build --workspace=apps/web` 通过

## 当前边界

- 本地模型文件需要提前准备好；当前没有下载 UI。
- 没有麦克风设备选择器，固定使用系统默认输入设备。
- 整理依赖 AIP Agent 默认模型；默认 DeepSeek 模型不可用时，会回退识别原文。
- 这是本地 CPU 识别，不是云端 ASR；首次加载模型会有短暂初始化时间。
