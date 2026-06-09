# Progress

## 2026-06-06

- 创建 `guitar-tab-ai` 项目，使用 Vite + React。
- 完成基础界面：
  - 音频导入
  - 内置测试样例
  - 原音频对照播放器
  - 实时 TAB 谱
  - 实时指板
  - 合成吉他音色播放
  - 节拍器
  - 速度控制
  - 文本 TAB 输出
- 将项目根目录的 `啊？mlkl？.mp3` 复制为 `public/test-track.mp3`，作为固定验收样例。
- 初始浏览器算法使用 YIN 音高检测，但真实 MP3 验收不够可靠。
- 接入 `@spotify/basic-pitch`，改为机器学习音频转 MIDI 作为主转录引擎。
- 复制 Basic Pitch 模型到 `public/basic-pitch-model/`。
- 修复 Basic Pitch JS 输入要求：
  - 转单声道
  - 重采样到 22050 Hz
- 修复 Basic Pitch JS 字段读取：
  - 正确字段是 `pitchMidi`
  - 错误字段 `pitch_midi` 已移除
- 增加 BPM 归一化，避免倍速估计影响谱面量化。
- 增加可演奏编配层：
  - 默认“可演奏编配”按 8 分音符网格聚合
  - “尽量完整”按 16 分音符网格聚合
  - 每个时间片优先保留高置信度主旋律音
  - 减少完整混音造成的音符过密
- 增加转谱后处理：
  - 合并相邻重复音
  - 剔除低可信孤立音
  - 限制异常大跳
  - 默认模式过滤低频混音干扰
- 增加页面转谱模式：
  - 主旋律优先
  - 可演奏编配
  - 尽量完整
- 切换转谱模式会对最近一次音频自动重新分析。
- 增加导出按钮：
  - TAB
  - JSON
  - MIDI
- 增加基础谱面编辑：
  - 点击 TAB 音符选中并试听
  - 删除选中音符
  - 改弦、改品
  - 修改开始时间和时值
  - 合并选中音符和下一个音符
  - 撤销/重做
  - 编辑后重新计算诊断指标，导出结果同步更新
- 修复播放停止时已排程合成音仍继续响的问题。
- 修复连续导入音频时旧对象 URL 未释放的问题。
- 改进合成吉他音色：
  - 从 oscillator 叠加改为 Karplus-Strong 风格拨弦模型。
  - 使用短噪声激励、延迟反馈、阻尼滤波和琴体高低通滤波。
  - 按弦、品位、音符时值调整亮度、衰减和轻微立体声位置。
  - 停止播放时会拉低尾音并断开反馈节点。
- 新增命令行验收脚本：`npm run transcribe:fixture`。
- 验收脚本输出：
  - `output/fixture-transcription.json`
  - `output/fixture-tab.txt`
- `npm run build` 已通过。

## 验收记录

### 第一次 Basic Pitch 验收

- 结果：源事件 5427 个，可演奏音符 0 个。
- 原因：字段读取错误，使用了 `pitch_midi`。
- 处理：改为 `pitchMidi`。

### 第二次 Basic Pitch 验收

- 结果：
  - duration: 269.10s
  - tempo: 108 BPM
  - source events: 5427
  - playable notes: 4743
  - confidence: 42%
- 判断：能生成谱，但过密，不可作为可演奏吉他谱。
- 处理：加入可演奏编配层。

### 第三次 Basic Pitch 验收

- 结果：
  - duration: 269.10s
  - tempo: 108 BPM
  - source events: 5427
  - playable notes: 2076
  - confidence: 50%
- 判断：
  - 可演奏编配层有效，音符数从 4743 降到 2076。
  - 置信度从 42% 提高到 50%。
  - 但平均每秒约 7.7 个音符，仍然偏密。
  - 脚本仍提示：音符密度很高，可能包含完整混音中的伴奏、鼓点或泛音。
- 输出：
  - `output/fixture-transcription.json`
  - `output/fixture-tab.txt`

### 第五次 Basic Pitch 验收

- 处理：
  - 默认“可演奏编配”加入音区过滤，保留 MIDI 45-78。
  - 编配后合并相邻重复音。
  - 删除低可信孤立音和异常大跳音。
- 结果：
  - duration: 269.10s
  - tempo: 108 BPM
  - source events: 3740
  - playable notes: 510
  - confidence: 56%
- 判断：
  - 音符数从 721 降到 510。
  - 平均每秒约 1.9 个音符。
  - MIDI 范围从 40-81 收敛到 45-78，减少低频混音干扰。
  - 脚本不再提示音符密度很高。
- 输出：
  - `output/fixture-transcription.json`
  - `output/fixture-tab.txt`

### 第四次 Basic Pitch 验收

- 处理：
  - 默认“可演奏编配”改为 8 分音符网格。
  - Basic Pitch 阈值和编配过滤阈值按转谱模式配置。
  - 每个时间片只保留 1 个最高可信事件。
- 结果：
  - duration: 269.10s
  - tempo: 108 BPM
  - source events: 3740
  - playable notes: 721
  - confidence: 55%
- 判断：
  - 音符数从 2076 降到 721。
  - 平均每秒约 2.7 个音符，默认编配已进入更可演奏范围。
  - 脚本不再提示音符密度很高。
- 输出：
  - `output/fixture-transcription.json`
  - `output/fixture-tab.txt`
