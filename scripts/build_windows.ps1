#Requires -Version 5.1
<#
.SYNOPSIS
    AI4Edu Windows x64 Standard Edition (.exe NSIS Installer, ~900 MB) One-Click Build Script.
    Bundles:
      - llama-server.exe (auto Vulkan GPU if Vulkan SDK installed, else universal AVX2 CPU)
      - Embedded Python 3.12 (10 MB portable, zero system Python required)
      - Offline Frontend (KaTeX + MathLive + Paper Builder + Handwriting Canvas)
      - Xiaomi-OCR-0 weights (~1.0 GiB, built-in OCR)
      - MiniCPM5-15B-LCO is downloaded inside the App via ModelScope China mirror on first launch.

.PARAMETER Backend
    auto (default: uses Vulkan if VULKAN_SDK is set, else CPU) | vulkan | cpu | cuda

.PARAMETER RebuildEngine
    Pass -RebuildEngine to force recompiling llama-server.exe even if already built.
#>
param(
    [ValidateSet("auto", "vulkan", "cpu", "cuda")]
    [string]$Backend = "auto",
    [switch]$RebuildEngine
)

$ErrorActionPreference = "Stop"

# Use UTF-8 output in PowerShell
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

$RootDir    = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$DesktopDir = Join-Path $RootDir "desktop"
$ResDir     = Join-Path $DesktopDir "src-tauri\resources"
$EngineSrc  = Join-Path $RootDir "engines\llama.cpp-omni"
$EngineBld  = Join-Path $EngineSrc "build-win"
$PyZip      = Join-Path $DesktopDir "win-deps\python-3.12.8-embed-amd64.zip"

function Write-Step($msg) {
    Write-Host ""
    Write-Host "==> $msg" -ForegroundColor Cyan
}

function Require-Cmd($name, $hint) {
    if (-not (Get-Command $name -ErrorAction SilentlyContinue)) {
        Write-Host ""
        Write-Host "[ERROR] 未找到命令 '$name'" -ForegroundColor Red
        Write-Host "安装指引：$hint" -ForegroundColor Yellow
        exit 1
    }
}

Write-Host "============================================================" -ForegroundColor DarkYellow
Write-Host "  AI4Edu Windows x64 标准版 (.exe) 一键打包脚本 (~900 MB)" -ForegroundColor DarkYellow
Write-Host "  内置 Xiaomi-OCR-0 + 绿色 Python，MiniCPM5 由魔搭国内直连下载" -ForegroundColor DarkYellow
Write-Host "============================================================" -ForegroundColor DarkYellow

Write-Step "[1/6] 检查编译工具链 (Rust / Node.js / CMake)..."
# Add common Cargo & CMake install paths automatically
$env:PATH = "$env:USERPROFILE\.cargo\bin;C:\Program Files\CMake\bin;$env:PATH"
Require-Cmd "cargo" "请先安装 Rust (https://rustup.rs) 或国内镜像，安装时选择 MSVC 工具链"
Require-Cmd "npm"   "请先安装 Node.js LTS (https://nodejs.org)"
Require-Cmd "cmake" "请先安装 CMake (https://cmake.org/download/) 并勾选 Add CMake to PATH，或运行 winget install Kitware.CMake"

# Check MSVC cl.exe or Visual Studio installation
$hasVs = (Get-Command "cl" -ErrorAction SilentlyContinue) -or
         (Test-Path "C:\Program Files\Microsoft Visual Studio\2022") -or
         (Test-Path "C:\Program Files (x86)\Microsoft Visual Studio\2022") -or
         (Test-Path "C:\Program Files\Microsoft Visual Studio\2019")
if (-not $hasVs) {
    Write-Host "[WARN] 未检测到 Visual Studio 2022 / C++ Build Tools，CMake 编译可能会失败。" -ForegroundColor Yellow
    Write-Host "       请安装 'Visual Studio Build Tools 2022' 并勾选「使用 C++ 的桌面开发」工作负载。" -ForegroundColor Yellow
}

Write-Step "[2/6] 校验离线前端资源 (KaTeX + MathLive) 与 Xiaomi-OCR-0 权重..."
if (-not (Test-Path (Join-Path $RootDir "frontend\vendor\katex\katex.min.js"))) {
    throw "缺少 frontend\vendor\katex\katex.min.js，请确认压缩包解压完整。"
}
if (-not (Test-Path (Join-Path $RootDir "frontend\vendor\mathlive\mathlive.min.js"))) {
    throw "缺少 frontend\vendor\mathlive\mathlive.min.js，请确认压缩包解压完整。"
}
$OcrModel  = Join-Path $RootDir "models\xiaomi-ocr-0\Xiaomi-OCR-0-Q8_0.gguf"
$OcrMmproj = Join-Path $RootDir "models\xiaomi-ocr-0\mmproj-Xiaomi-OCR-0-F16.gguf"
if (-not (Test-Path $OcrModel) -or -not (Test-Path $OcrMmproj)) {
    throw "缺少 Xiaomi-OCR-0 权重文件，请确认 models\xiaomi-ocr-0\ 目录解压完整。"
}
Write-Host "    离线 KaTeX / MathLive / Xiaomi-OCR-0 校验通过。" -ForegroundColor Green

Write-Step "[3/6] 编译 Windows 版 llama-server.exe (含 LES 1.0 + 多模态支持)..."
$PatchScript = Join-Path $RootDir "patches\llama-server\apply_patches.ps1"
if (Test-Path $PatchScript) {
    & $PatchScript -EngineDir $EngineSrc
}
$ResolvedBackend = $Backend
if ($ResolvedBackend -eq "auto") {
    if ($env:VULKAN_SDK -and (Test-Path $env:VULKAN_SDK)) {
        $ResolvedBackend = "vulkan"
    } else {
        $ResolvedBackend = "cpu"
    }
}
Write-Host "    选择推理加速后端: $ResolvedBackend (如已安装 Vulkan SDK 会自动开启全品牌核显/独显加速)" -ForegroundColor Gray

$LlamaExeCandidates = @(
    (Join-Path $EngineBld "bin\Release\llama-server.exe"),
    (Join-Path $EngineBld "bin\llama-server.exe")
)
$LlamaExe = $LlamaExeCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1

if ($RebuildEngine -or -not $LlamaExe) {
    $cmakeArgs = @(
        "-S", $EngineSrc,
        "-B", $EngineBld,
        "-DCMAKE_BUILD_TYPE=Release",
        "-DBUILD_SHARED_LIBS=OFF",
        "-DGGML_NATIVE=OFF",
        "-DGGML_AVX2=ON",
        "-DGGML_FMA=ON",
        "-DGGML_F16C=ON",
        "-DLLAMA_CURL=OFF",
        "-DLLAMA_OPENSSL=OFF",
        "-DLLAMA_USE_PREBUILT_UI=OFF",
        "-DLLAMA_BUILD_UI=OFF"
    )
    if ($ResolvedBackend -eq "vulkan") {
        $cmakeArgs += "-DGGML_VULKAN=ON"
    } elseif ($ResolvedBackend -eq "cuda") {
        $cmakeArgs += "-DGGML_CUDA=ON"
    }

    & cmake @cmakeArgs
    if ($LASTEXITCODE -ne 0) { throw "CMake 配置失败，请确认已安装 Visual Studio C++ Build Tools。" }

    $jobs = [Math]::Max(2, [Environment]::ProcessorCount)
    & cmake --build $EngineBld --config Release --target llama-server -j $jobs
    if ($LASTEXITCODE -ne 0) { throw "llama-server.exe 编译失败。" }

    $LlamaExe = $LlamaExeCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
    if (-not $LlamaExe) { throw "编译完成但未找到 llama-server.exe。" }
}
Write-Host "    llama-server.exe 就绪: $LlamaExe" -ForegroundColor Green

Write-Step "[4/6] 准备绿色内置 Python 3.12 与应用资源目录..."
if (Test-Path $ResDir) { Remove-Item -Recurse -Force $ResDir }
New-Item -ItemType Directory -Force -Path (Join-Path $ResDir "bin") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $ResDir "backend") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $ResDir "frontend") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $ResDir "python") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $ResDir "models\xiaomi-ocr-0") | Out-Null

# Copy llama-server.exe and any sibling DLLs (if CUDA/Vulkan produced any)
$ExeDir = Split-Path -Parent $LlamaExe
Copy-Item -Force $LlamaExe (Join-Path $ResDir "bin\llama-server.exe")
Get-ChildItem -Path $ExeDir -Filter "*.dll" -ErrorAction SilentlyContinue | ForEach-Object {
    Copy-Item -Force $_.FullName (Join-Path $ResDir "bin\$($_.Name)")
}

# Copy backend & frontend
Copy-Item -Recurse -Force (Join-Path $RootDir "backend\*") (Join-Path $ResDir "backend\")
Get-ChildItem -Path (Join-Path $ResDir "backend") -Recurse -Directory -Filter "__pycache__" | Remove-Item -Recurse -Force
Copy-Item -Recurse -Force (Join-Path $RootDir "frontend\*") (Join-Path $ResDir "frontend\")

# Extract Windows Embeddable Python 3.12 (pre-bundled in desktop\win-deps\)
if (-not (Test-Path $PyZip)) {
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $PyZip) | Out-Null
    Write-Host "    正在从华为云镜像下载绿色嵌入式 Python 3.12 (约 11 MB)..."
    try {
        Invoke-WebRequest -Uri "https://mirrors.huaweicloud.com/python/3.12.8/python-3.12.8-embed-amd64.zip" -OutFile $PyZip -UseBasicParsing
    } catch {
        Invoke-WebRequest -Uri "https://www.python.org/ftp/python/3.12.8/python-3.12.8-embed-amd64.zip" -OutFile $PyZip -UseBasicParsing
    }
}
Expand-Archive -Path $PyZip -DestinationPath (Join-Path $ResDir "python") -Force

# Quick sanity test on embedded python.exe
$EmbPy = Join-Path $ResDir "python\python.exe"
& $EmbPy -c "import sqlite3, ctypes, urllib.request, json; print('Embedded Python OK')"
if ($LASTEXITCODE -ne 0) { throw "内置 Python 自检失败。" }

# Bundle Xiaomi-OCR-0 (~1.0 GiB); MiniCPM5 is intentionally NOT bundled (downloaded via ModelScope inside App)
Write-Host "    打包内置 Xiaomi-OCR-0 (~1.0 GiB)..."
Copy-Item -Force $OcrModel  (Join-Path $ResDir "models\xiaomi-ocr-0\Xiaomi-OCR-0-Q8_0.gguf")
Copy-Item -Force $OcrMmproj (Join-Path $ResDir "models\xiaomi-ocr-0\mmproj-Xiaomi-OCR-0-F16.gguf")

Write-Step "[5/6] 安装 Tauri v2 CLI 依赖..."
Set-Location $DesktopDir
if (-not (Test-Path (Join-Path $DesktopDir "node_modules"))) {
    # Use npmmirror in China for fast local builds; keep default npm registry in GitHub Actions CI
    if (-not $env:CI -and -not $env:npm_config_registry) {
        $env:npm_config_registry = "https://registry.npmmirror.com"
    }
    & npm install
    if ($LASTEXITCODE -ne 0) { throw "npm install 失败。" }
}

Write-Step "[6/6] 构建 Windows .exe 安装包 (Tauri v2 NSIS)..."
# Speed up Cargo crate downloads in China if user hasn't set custom mirrors
if (-not $env:CARGO_REGISTRIES_CRATES_IO_PROTOCOL) {
    $env:CARGO_REGISTRIES_CRATES_IO_PROTOCOL = "sparse"
}
& npx tauri build --bundles nsis
if ($LASTEXITCODE -ne 0) { throw "Tauri 构建失败。" }

$NsisDir = Join-Path $DesktopDir "src-tauri\target\release\bundle\nsis"
$SetupExe = Get-ChildItem -Path $NsisDir -Filter "*.exe" | Sort-Object LastWriteTime -Descending | Select-Object -First 1

Write-Host ""
Write-Host "============================================================" -ForegroundColor Green
Write-Host "  ✅ Windows 安装包构建完成！" -ForegroundColor Green
if ($SetupExe) {
    $sizeMb = [Math]::Round($SetupExe.Length / 1MB, 1)
    Write-Host "  安装包路径: $($SetupExe.FullName) ($sizeMb MB)" -ForegroundColor Green
}
Write-Host "  便携运行版: $(Join-Path $DesktopDir 'src-tauri\target\release\ai4edu-desktop.exe')" -ForegroundColor Gray
Write-Host "============================================================" -ForegroundColor Green
Write-Host "提示：安装后打开 AI4Edu，在「模型引擎与设置」点一键下载即可通过魔搭国内高速拉取 MiniCPM5。" -ForegroundColor Cyan

if (-not $env:CI -and (Test-Path $NsisDir)) {
    Start-Process explorer.exe $NsisDir
}
