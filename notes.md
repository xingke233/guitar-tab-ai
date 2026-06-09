# Notes

## Basic Pitch JS 使用要点

- 包名：`@spotify/basic-pitch`
- 主类：`BasicPitch`
- 转换链路：
  1. `evaluateModel`
  2. `outputToNotesPoly`
  3. `addPitchBendsToNoteEvents`
  4. `noteFramesToTime`

## 输入要求

- Basic Pitch JS 的 `evaluateModel` 对 `AudioBuffer` 输入要求很严格：
  - sampleRate 必须是 22050
  - numberOfChannels 必须是 1
- 当前项目使用 `Float32Array` 输入，手动完成：
  - stereo -> mono
  - 44100 Hz -> 22050 Hz

## 字段名

- JS 版 `noteFramesToTime` 输出字段是：
  - `startTimeSeconds`
  - `durationSeconds`
  - `pitchMidi`
  - `amplitude`
  - `pitchBends`
- 不要使用 Python 风格字段 `pitch_midi`。

## 当前 MP3 验收问题

- 目标 MP3 长度约 269.10 秒。
- Basic Pitch 可以识别出大量源事件。
- 完整混音会导致音符过密。
- 需要通过编配层把模型输出变成可弹吉他谱。
- 第五次验收默认“可演奏编配”结果：
  - source events: 3740
  - playable notes: 510
  - confidence: 56%
  - MIDI range: 45-78
  - 未触发音符密度警告。

## 转谱模式

- 主旋律优先：
  - 8 分音符网格。
  - 更高 Basic Pitch 阈值。
  - MIDI 52-76 音区过滤。
  - 适合从完整混音中抽主线。
- 可演奏编配：
  - 默认模式。
  - 8 分音符网格。
  - 每个时间片只保留 1 个最高可信音符。
  - MIDI 45-78 音区过滤，减少低频混音干扰。
- 尽量完整：
  - 16 分音符网格。
  - 最多保留双音。
  - 保留标准吉他可演奏 MIDI 40-83。
  - 用于检查模型识别出的更多复音信息。

## 转谱后处理

- 合并相邻重复音，减少同一音被切成多个短音。
- 删除低可信孤立音，降低混音鼓点、泛音、瞬态噪声进入谱面的概率。
- 删除低可信异常大跳音，减少把位突然跳远的问题。
- 不同模式使用不同音区和跳跃阈值；“尽量完整”最宽松，“主旋律优先”最严格。

## 导出

- TAB 导出为纯文本。
- JSON 导出当前页面完整 `tab` 对象，包含诊断和音符位置信息。
- MIDI 导出为 Format 0 单轨 MIDI，使用标准 MIDI program 24 作为尼龙弦吉他音色。

## 谱面编辑

- 点击 TAB 上的音符会选中该音符并试听。
- 侧边栏编辑器可以：
  - 切换到同音高可用弦位。
  - 修改品位，品位变化会同步更新 MIDI 音高和音名。
  - 修改开始时间和时值。
  - 删除当前音符。
  - 合并当前音符和下一个音符。
  - 撤销和重做最近编辑。
- 编辑后会重新计算诊断指标，并更新页面中的文本 TAB、JSON 导出和 MIDI 导出。

## 合成吉他音色

- 当前试听和整谱播放使用 Karplus-Strong 风格拨弦模型。
- 实现方式：
  - 用短噪声 burst 模拟拨片激励。
  - 用 `DelayNode` 的音高周期和反馈环模拟琴弦振动。
  - 用低通阻尼模拟弦能量衰减。
  - 用高通/低通组合削掉过低 rumble 和过亮电子感。
  - 根据弦号、品位和音符时值调整亮度、衰减和声像。
- 停止播放时会停止激励源、拉低 voice 输出，并延迟断开反馈节点，避免旧尾音继续响。

## 性能

- 当前命令行转录使用 TensorFlow.js 纯 JS 后端。
- 运行 269 秒 MP3 会比较慢。
- TensorFlow.js 会提示安装 node backend 加速。
- 后续可考虑 `@tensorflow/tfjs-node`，但需要确认当前 Node/系统版本兼容性。

## 本地运行

```bash
npm run dev -- --host 127.0.0.1
```

页面地址：

```text
http://127.0.0.1:5173/
```

命令行验收：

```bash
npm run transcribe:fixture
```

输出文件：

```text
output/fixture-transcription.json
output/fixture-tab.txt
```
