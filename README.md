# Ai4edu-math · 高中数学离线 AI 讲批练助手

> 面向高中生与数学教师的 **100% 本地离线「讲 · 批 · 练 · 测」一体化桌面应用**（支持 macOS Apple Silicon & Windows x64）。

## 核心特性
- **完全离线运行**：`Xiaomi-OCR-0`（约 1 秒级公式识题）+ `MiniCPM5-15B-A2.5B-LCO`（本地推理），支持一键切换 **全驻高速模式** 与 **LES 1.0 省内存模式**（8GB / 12GB 轻薄本亦可流畅运行）。
- **学习模式（讲 · 批 · 练 四步引导闭环）**：识题确认 → L1/L2/L3 阶梯苏格拉底提示（绝不剧透）→ 手写/公式作答批改（防注入、一题多解、自动入错题本）→ 离线相似题检索 & AI 变式命题。
- **解答模式**：直接给出符合高考评分标准的规范详解与思考过程。
- **题库模式与自定义合集**：内置 36 道高中数学高频母题与 5 个精选合集，支持自定义合集、拍照/公式录题与多选出卷。
- **一键出卷与高清打印**：支持学生做题卷 / 题答分离卷 / 错题精讲本，支持 A4 单栏 / A3 双栏、超宽公式防溢出自适应缩放、原生打印存矢量 PDF 与单文件离线 HTML 试卷导出。
- **零 LaTeX 门槛输入**：内置离线 MathLive 2D 可视化公式面板、点击预览反向编辑，以及调用本地 `Xiaomi-OCR-0` 的离线手写画板。

详细功能说明请阅读 [FEATURES.md](FEATURES.md)。

## 快速开发运行（macOS / Linux / Windows）
```bash
# macOS / Linux 一键启动 Web 预览（http://127.0.0.1:8000）
./start.sh
```

## 桌面端打包
- **Windows `.exe` 云端自动打包**：已配置 `.github/workflows/build-windows.yml`，在 GitHub Actions 点击 **Run workflow** 或推送 `v*` 标签即可云端自动构建带 Vulkan 加速的 ~900 MB 标准安装包（内置 `Xiaomi-OCR-0` 与绿色 Python，首次打开通过国内魔搭高速下载 `MiniCPM5`）。
- **Windows 本地打包**：详见 [WINDOWS_BUILD_GUIDE.md](WINDOWS_BUILD_GUIDE.md)。
- **macOS `.dmg` 本地打包**：运行 `./scripts/build_tauri_app.sh`（或 `BUNDLE_ALL=1 ./scripts/build_tauri_app.sh` 打全量包）。
