# AI4Edu · Windows 版（~900 MB 魔搭下载版）一键打包指南

本压缩包已经预置了：
- 完整跨平台前后端源码（学习模式 / 解答模式 / 题库合集 / 一键出卷 / 2D 可视化公式面板 / 手写画板）
- 离线 **KaTeX** + **MathLive** 数学字体与编辑器
- 离线 **Xiaomi-OCR-0**（~1.0 GB 识题模型，无需重复下载）
- Windows 官方 **绿色嵌入式 Python 3.12**（~11 MB，打包后目标电脑无需安装 Python）
- `llama.cpp-omni` 完整 C++ 源码（含 Windows MSVC 兼容版 `llama-server`）

---

## 一、Windows 打包机需要预先安装的 4 个基础工具

只需在打包用的这台 Windows 电脑上安装（**最终打出来的 `.exe` 发给别人时，别人电脑什么都不用装**）：

1. **Visual Studio Build Tools 2022**（勾选「**使用 C++ 的桌面开发**」）
2. **CMake**（`winget install Kitware.CMake`，安装后重启终端）
3. **Node.js LTS**（`winget install OpenJS.NodeJS.LTS`）
4. **Rust（MSVC 版）**：在 PowerShell 运行（国内镜像极速安装）：
   ```powershell
   $env:RUSTUP_DIST_SERVER="https://rsproxy.cn"
   $env:RUSTUP_UPDATE_ROOT="https://rsproxy.cn/rustup"
   winget install Rustlang.Rustup
   ```
5. *(可选，强烈推荐)* **Vulkan SDK**（https://vulkan.lunarg.com/sdk/home）：
   - 装了之后脚本会自动开启 `-DGGML_VULKAN=ON`，产出的 `llama-server.exe` **一套包通吃 Intel 核显 / AMD 核显 / NVIDIA 独显**；
   - 不装也能顺利编译（自动走通用 AVX2 CPU 模式）。

> 提示：为了加快首次编译下载 Rust 依赖，建议在 `%USERPROFILE%\.cargo\config.toml` 配置国内 rsproxy 镜像（也可直接联网下载）：
> ```toml
> [source.crates-io]
> replace-with = 'rsproxy-sparse'
> [source.rsproxy-sparse]
> registry = "sparse+https://rsproxy.cn/index/"
> ```

---

## 二、一键打包（1 条命令 / 双击即可）

将本压缩包解压到**纯英文路径**（例如 `D:\AI4Edu-WinKit`），然后任选一种方式：

- **方式 1（最简单）**：直接双击根目录的 **`build_windows.bat`**
- **方式 2（PowerShell）**：右键空白处「在终端中打开」，运行：
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\scripts\build_windows.ps1
  ```
  - 如需强制指定后端，可加参数：`-Backend vulkan` / `-Backend cpu` / `-Backend cuda`

打包完成后会自动弹出输出文件夹，最终安装包位于：
```
desktop\src-tauri\target\release\bundle\nsis\AI4Edu_0.1.0_x64-setup.exe
```

---

## 三、用户安装与使用体验
1. 双击 `AI4Edu_0.1.0_x64-setup.exe`（简体中文安装向导，约 900 MB），无需管理员权限即可安装。
2. 安装后 **拍照识题（Xiaomi-OCR-0）、题库合集、一键出卷、2D 公式面板与手写画板** 立即可用。
3. 首次使用 AI 推理时，在界面提示中点 **「一键国内极速下载」**，通过魔搭 ModelScope 国内直连拉取 `MiniCPM5-15B-LCO`（支持断点续传；8GB/12GB 电脑自动开启 LES 1.0 省内存模式）。
