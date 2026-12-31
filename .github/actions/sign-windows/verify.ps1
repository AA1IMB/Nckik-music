param(
  [Parameter(Mandatory)][ValidateSet('engine', 'packages')][string]$Stage,
  [Parameter(Mandatory)][string]$Version,
  [Parameter(Mandatory)][string]$Source,
  [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$CertificateHash
)
$ErrorActionPreference = 'Stop'
if ($Stage -eq 'engine') {
  $names = @('nckik-audio.exe')
  $destination = 'player/bin'
} else {
  $names = @("NckiksMusic-Setup-$Version.exe", "NckiksMusic-Portable-$Version.exe")
  $destination = 'player/dist/release-out'
}
$files = @(Get-ChildItem -LiteralPath $Source -Force)
if ($files.Count -ne $names.Count) { throw '签名返回的文件数量异常' }
foreach ($file in $files) {
  if ($file.PSIsContainer -or $file.LinkType -or $file.Name -cnotin $names) {
    throw "签名返回的文件不符合预期 $($file.Name)"
  }
  $signature = Get-AuthenticodeSignature -LiteralPath $file.FullName
  if ($signature.Status -ne 'Valid' -or !$signature.TimeStamperCertificate -or
      $signature.SignerCertificate.GetCertHashString([System.Security.Cryptography.HashAlgorithmName]::SHA256) -ne $CertificateHash) {
    throw "签名、时间戳或证书指纹校验失败 $($file.Name)"
  }
  if ($file.VersionInfo.ProductName -cne "Nckik's music" -or $file.VersionInfo.ProductVersion -cne $Version) {
    throw "产品名或版本不匹配 $($file.Name)"
  }
}
# 全部通过才允许进入下一阶段。
New-Item -ItemType Directory -Force -Path $destination | Out-Null
foreach ($file in $files) {
  Copy-Item -LiteralPath $file.FullName -Destination $destination -Force
}
