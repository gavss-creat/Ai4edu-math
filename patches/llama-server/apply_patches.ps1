#Requires -Version 5.1
<#
  Applies AI4Edu patches to engines/llama.cpp-omni:
  1. Adds llama-server target (tools/server/llama-server-main.cpp + CMakeLists.txt)
  2. Fixes 2 upstream MSVC compatibility bugs in llama.cpp-omni:
     - src/llama-mmap.h: missing #include <string> for std::string path() const
     - src/llama-moe-slot.cpp: missing struct iovec & ssize_t typedef under #ifdef _WIN32
#>
param(
    [string]$EngineDir = ""
)

$ErrorActionPreference = "Stop"
$PatchDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $EngineDir) {
    $RootDir = Split-Path -Parent (Split-Path -Parent $PatchDir)
    $EngineDir = Join-Path $RootDir "engines\llama.cpp-omni"
}

if (-not (Test-Path $EngineDir)) {
    throw "Engine directory not found: $EngineDir"
}

# 1. Install llama-server-main.cpp & append CMake target if not already present
Copy-Item -Force (Join-Path $PatchDir "llama-server-main.cpp") (Join-Path $EngineDir "tools\server\llama-server-main.cpp")
$cmakeFile = Join-Path $EngineDir "tools\server\CMakeLists.txt"
$cmakeText = Get-Content $cmakeFile -Raw -Encoding UTF8
if ($cmakeText -notmatch "set\(TARGET_SERVER llama-server\)") {
    $appendText = Get-Content (Join-Path $PatchDir "CMakeLists.txt.append") -Raw -Encoding UTF8
    Add-Content -Path $cmakeFile -Value $appendText -Encoding UTF8
    Write-Host "Patched tools/server/CMakeLists.txt with llama-server target."
}

# 2. Fix src/llama-mmap.h missing #include <string> on MSVC
$mmapH = Join-Path $EngineDir "src\llama-mmap.h"
$mmapText = Get-Content $mmapH -Raw -Encoding UTF8
if ($mmapText -notmatch "#include <string>") {
    $mmapText = $mmapText -replace "#include <cstdio>", "#include <cstdio>`n#include <string>"
    [System.IO.File]::WriteAllText($mmapH, $mmapText, [System.Text.UTF8Encoding]::new($false))
    Write-Host "Patched src/llama-mmap.h (#include <string>)."
}

# 3. Fix src/llama-moe-slot.cpp missing struct iovec and ssize_t under #ifdef _WIN32
$moeCpp = Join-Path $EngineDir "src\llama-moe-slot.cpp"
$moeText = Get-Content $moeCpp -Raw -Encoding UTF8
if ($moeText -notmatch "struct iovec \{") {
    $replacement = "#ifdef _WIN32`n#include <cstddef>`n#include <fcntl.h>`n#include <io.h>`nstruct iovec { void * iov_base; size_t iov_len; };`nusing ssize_t = ptrdiff_t;"
    $moeText = $moeText -replace "#ifdef _WIN32\r?\n#include <fcntl\.h>\r?\n#include <io\.h>", $replacement
    [System.IO.File]::WriteAllText($moeCpp, $moeText, [System.Text.UTF8Encoding]::new($false))
    Write-Host "Patched src/llama-moe-slot.cpp (Windows iovec + ssize_t)."
}
