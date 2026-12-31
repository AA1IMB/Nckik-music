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
$res = Join-Path $here 'nckik_audio.res'
$version = (Get-Content (Join-Path $playerDir 'package.json') -Raw | ConvertFrom-Json).version
if ($version -notmatch '^([0-9]+)\.([0-9]+)\.([0-9]+)(-[a-zA-Z0-9.-]+)?$') {
  throw '音频引擎版本格式无效'
}
$parts = $Matches[1..3]
& rc.exe /nologo /fo $res /d "MAJOR_VER=$($parts[0])" /d "MINOR_VER=$($parts[1])" /d "PATCH_VER=$($parts[2])" /d "PRODUCT_VER=`"$version`"" (Join-Path $here 'version.rc')
if ($LASTEXITCODE -ne 0) { throw '编译音频引擎版本信息失败' }

& cl.exe /nologo /O2 /MT /EHsc /std:c++20 /utf-8 /DUNICODE /D_UNICODE /DWIN32_LEAN_AND_MEAN /DNOMINMAX /GL /Gy /Gw `
  $src $res "/Fo:$obj" "/Fe:$out" ole32.lib avrt.lib mfplat.lib mfreadwrite.lib mfuuid.lib propsys.lib ksuser.lib /link /LTCG /OPT:REF /OPT:ICF
$rc = $LASTEXITCODE
Remove-Item $obj, $res -Force -ErrorAction SilentlyContinue
if ($rc -ne 0) {
  throw "编译 nckik-audio.exe 失败 (exit=$rc)"
}

$len = (Get-Item $out).Length
Write-Host "Built $out ($([math]::Round($len / 1024, 1)) KB)"
