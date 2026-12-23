# Ai4edu-math · 高中数学离线 AI 讲批练助手

> 面向高中生与数学教师的 **100% 本地离线「讲 · 批 · 练 · 测」一体化桌面应用**（支持 macOS Apple Silicon & Windows x64）。  
> 零云端 API 费用、断网可用、内置视觉识题与端侧数学大模型，兼顾 8GB / 12GB 轻薄本低内存运行。

## 🎬 产品演示宣传片（42s 实机演示）

https://github.com/user-attachments/assets/82a8833c-9280-40ec-91fa-dbdc4a0b2645

> 全程包含实机操作演示：2D 可视化公式输入与离线手写识题 → L1/L2/L3 阶梯苏格拉底引导与逐行批改 → 整卷智能导入与右侧题库树状目录 → 一键组卷与 A4/A3 高清排版打印。

## 📦 开箱即用安装包下载

前往 [**Releases · v0.2.0-win**](https://github.com/gavss-creat/Ai4edu-math/releases/tag/v0.2.0-win) 直接下载对应平台安装包（已内置 `Xiaomi-OCR-0` 识题模型与运行时环境，首次启动可通过国内魔搭高速下载 `MiniCPM5`）：

| 平台 | 安装包 | 说明 |
| :--- | :--- | :--- |
| **macOS (Apple Silicon)** | [`AI4Edu_0.1.0_aarch64.dmg`](https://github.com/gavss-creat/Ai4edu-math/releases/download/v0.2.0-win/AI4Edu_0.1.0_aarch64.dmg) | M1 / M2 / M3 / M4 Metal GPU 加速 |
| **Windows (x64)** | [`AI4Edu_0.1.0_x64-setup.exe`](https://github.com/gavss-creat/Ai4edu-math/releases/download/v0.2.0-win/AI4Edu_0.1.0_x64-setup.exe) | 支持 Vulkan 核显 / 独显加速与 CPU 兜底 |

## ✨ 核心特性

- **完全离线 · 双内存档位**：集成 `Xiaomi-OCR-0`（约 1 秒级公式识题）+ `MiniCPM5-15B-A2.5B-LCO`（端侧数学推理），支持一键切换 **全驻高速模式** 与 **LES 1.0 省内存模式**（8GB / 12GB 电脑亦可流畅运行）。
- **学习模式（讲 · 批 · 练 四步闭环）**：识题确认 → L1/L2/L3 阶梯苏格拉底提示（启发思路、绝不剧透）→ 手写/公式作答逐行批改（支持防提示词注入、一题多解、自动入错题本）→ 离线相似题检索 & AI 变式巩固。
- **解答模式**：一键生成符合高考评分标准的规范详解，支持展开/折叠完整思考推理过程。
- **零 LaTeX 门槛输入**：内置离线 MathLive **2D 可视化公式面板**、点击渲染预览反向编辑，以及直接调用本地 `Xiaomi-OCR-0` 的 **离线手写画板**。
- **整卷导入 & 右侧可折叠题库树**：支持 `.docx` 试卷、多张试卷拍照/截图或纯文本一键智能拆题入库（自动保留 `(1)(2)` 小问与解析匹配），学习/解答模式下可通过右侧可折叠树状目录按合集/试卷快速抽题练习。
- **题库管理与一键高清出卷**：内置高中数学高频母题与精选合集，支持自定义合集、多选组卷、学生做题卷 / 题答分离卷 / 错题精讲本 3 种版式、A4 单栏 / A3 双栏切换、超宽公式防溢出自适应缩放、原生矢量 PDF 打印与单文件离线 HTML 导出。

完整功能介绍请阅读 [FEATURES.md](FEATURES.md)。

## 🚀 快速开发运行（macOS / Linux / Windows）

```bash
# macOS / Linux 一键启动本地 Web 预览（http://127.0.0.1:8000）
./start.sh
```

## 🛠️ 桌面端打包

- **云端自动打包（GitHub Actions）**：
  - Windows `.exe`：`.github/workflows/build-windows.yml`
  - macOS `.dmg`：`.github/workflows/build-macos.yml`
  - 在仓库 **Actions** 页面点击 **Run workflow** 或推送 `v*` 标签即可云端自动构建。
- **Windows 本地打包**：详见 [WINDOWS_BUILD_GUIDE.md](WINDOWS_BUILD_GUIDE.md)。
- **macOS 本地打包**：运行 `./scripts/build_tauri_app.sh`（或 `BUNDLE_ALL=1 ./scripts/build_tauri_app.sh` 打全量离线包）。
