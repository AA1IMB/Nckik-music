$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$playerDir = Split-Path -Parent $here
$binDir = Join-Path $playerDir 'bin'
New-Item -ItemType Directory -Force -Path $binDir | Out-Null

if ($env:VSCMD_ARG_TGT_ARCH -ne 'x64' -or -not (Get-Command cl.exe -CommandType Application -ErrorAction SilentlyContinue)) {
  throw '请在 Visual Studio 的 x64 开发者 PowerShell 中运行此脚本。'
}

$src = Join-Path $here 'nckik_audio.cpp'
$out = Join-Path $binDir 'nckik-audio.exe'
$obj = Join-Path $here 'nckik_audio.obj'

& cl.exe /nologo /O2 /MT /EHsc /std:c++20 /utf-8 /DUNICODE /D_UNICODE /DWIN32_LEAN_AND_MEAN /DNOMINMAX /GL /Gy /Gw `
  $src "/Fo:$obj" "/Fe:$out" ole32.lib avrt.lib mfplat.lib mfreadwrite.lib mfuuid.lib propsys.lib ksuser.lib /link /LTCG /OPT:REF /OPT:ICF
$rc = $LASTEXITCODE
Remove-Item $obj -Force -ErrorAction SilentlyContinue
if ($rc -ne 0) {
  throw "编译 nckik-audio.exe 失败 (exit=$rc)"
}

$len = (Get-Item $out).Length
Write-Host "Built $out ($([math]::Round($len / 1024, 1)) KB)"
