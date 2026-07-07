# 语料标注工作台 UI 设计改进

## 最终版本 — 全面 UI 优化

### 整体风格
- 统一扁平化设计，去除毛玻璃 (backdrop-filter)、渐变背景、过度阴影
- 更克制的中性色体系：白色卡片 + 暖米/奶油色背景，减少视觉噪音（详见末尾「背景暖色化」）
- 统一圆角 12px (卡片)、边框 1px + 6-10% 透明度

### 具体改动

#### App.vue — 布局框架
- 纯色背景替代径向渐变，更干净
- Header 纯白背景，去除 backdrop-filter
- 主区域间距收窄至 8px

#### AudioWaveform — 波形卡片
- 卡片与周围视觉融合，上边距 8px
- 阴影轻量化 (1px 4px)，弧度降至 12px

#### CorpusPanel — 语料列表
- 搜索栏更扁平，阴影收窄
- 时间组卡片阴影从 14px 降至 3px

#### CorpusLine — 核心文本显示 ✨
- 取消宽屏双列 grid 布局，统一垂直卡片
- 说话人徽章按说话人着色 (蓝/绿/橙)，替换统一灰色
- 文本行高 1.85、字号 14px，提升可读性
- 左边框从 4px 降至 3px，更精致
- 标注标签去除阴影，视觉更干净
- 活跃脉冲动画简化

#### WarningsPanel
- 宽度从 310px 缩至 280px
- 警告项改为白底 + 橙色左边框，替代渐变黄色背景
- 圆角和阴影统一

#### TagBadge
- 去除阴影

### 技术
- TypeScript + Vite 构建通过
- CSS 从 27.49 KB 优化至 26.75 KB（暖色化后）

### 背景暖色化（暖色调改造）
- 整套中性冷蓝灰背景/边框映射为协调的暖米、奶油色系（页面底/胶囊/按钮/搜索栏/进度条/悬停/波形条等）
- 暖色映射：根背景 `#eef1f6`/`#f2f4f7` → `#f4ede2`；胶囊/搜索 `#f1f4f8`/`#f3f6fa` → `#f4ede1`；浅暖白 `#f8fafc`/`#fafbfc`/`#fbfdff` → `#faf5ec`/`#fdfbf7`；活跃行 `#f7faff` → `#fdfbf6`；波形条 `#c8d0dc` → `#cdc3b5`
- 保留：主蓝 `#2f7fd3`、说话人色 (蓝/绿/橙)、状态色 (绿/红/黄)、白卡片
- 覆盖 7 个文件：App.vue / AudioWaveform / CorpusPanel / CorpusLine / WarningsPanel / FileUploader / style.css
- 用一次性映射脚本替换，Vite 构建通过
