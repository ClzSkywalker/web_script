#Requires -Version 5.1
<#
.SYNOPSIS
  为 PWA 局域网伺服（scripts/serve-pwa.mjs）生成证书。
.DESCRIPTION
  生成两张证书：本地根 CA（10 年）+ 服务器证书（3 年，SAN 含本机局域网 IPv4、127.0.0.1、localhost）。
  产物全部落在项目的 .certs/（已 gitignore），随后把两张证书从当前用户的证书库移除——伺服只读文件，不依赖证书库。
    ca.cer                  根证书（DER）。拷到手机上安装，手机才会信任这台电脑的 HTTPS
    server.pfx              服务器证书 + 私钥
    server-passphrase.txt   PFX 口令。只为满足 PFX 格式要求而随机生成，与私钥放在一起，不提供额外保护
  手机装过根证书后不要重复生成：-Force 会换掉根证书，手机上的旧证书随即失效，需要重装。
  只有电脑的局域网 IP 变了（且手机要用新地址访问）才需要重新生成。
.PARAMETER IpAddresses
  写进服务器证书 SAN 的 IPv4。默认自动取本机所有非回环、非链路本地的 IPv4。
.PARAMETER Force
  .certs/ 里已有证书时覆盖。
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\gen-cert.ps1
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\gen-cert.ps1 -IpAddresses 192.168.0.60,10.0.0.8 -Force
#>
[CmdletBinding()]
param(
  [string[]]$IpAddresses = @(),
  [switch]$Force
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$certDir = Join-Path $projectRoot '.certs'
$pfxPath = Join-Path $certDir 'server.pfx'
$store = 'Cert:\CurrentUser\My'

if ((Test-Path $pfxPath) -and -not $Force) {
  Write-Host "已存在 $pfxPath。要重新生成请加 -Force（会换掉根证书，手机需要重装 ca.cer）。"
  exit 1
}

if (-not $IpAddresses -or $IpAddresses.Count -eq 0) {
  $IpAddresses = @(Get-NetIPAddress -AddressFamily IPv4 |
    Where-Object { $_.IPAddress -ne '127.0.0.1' -and $_.IPAddress -notlike '169.254.*' } |
    Select-Object -ExpandProperty IPAddress -Unique)
}
$IpAddresses = @(@('127.0.0.1') + $IpAddresses | Select-Object -Unique)

# 删除证书在证书库里留下的私钥容器（只删证书不删它，%APPDATA%\Microsoft\Crypto\Keys 会一直攒文件）
function Remove-PrivateKey([System.Security.Cryptography.X509Certificates.X509Certificate2] $Cert) {
  try {
    $key = [System.Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($Cert)
    if ($key -is [System.Security.Cryptography.RSACng]) { $key.Key.Delete() }
    elseif ($key -is [System.Security.Cryptography.RSACryptoServiceProvider]) { $key.PersistKeyInCsp = $false; $key.Clear() }
  } catch {
    Write-Verbose "私钥容器未清理（无碍，只是留一个孤儿文件）：$($_.Exception.Message)"
  }
}

$created = @()
try {
  $root = New-SelfSignedCertificate `
    -Type Custom `
    -Subject 'CN=Torn Workbench LAN Root CA' -FriendlyName 'Torn Workbench LAN Root CA' `
    -KeyExportPolicy Exportable -KeyUsage CertSign, CRLSign, DigitalSignature `
    -KeyLength 2048 -HashAlgorithm SHA256 `
    -TextExtension @('2.5.29.19={critical}{text}CA=TRUE') `
    -NotAfter (Get-Date).AddYears(10) -CertStoreLocation $store
  $created += $root

  # 本机的 New-SelfSignedCertificate（PKI 1.0，Windows PowerShell 5.1 与 PowerShell 7 相同）没有 -IpAddresses 参数，
  # 所以 SAN 整条用扩展文本写入；用了 -TextExtension 就不再给 -DnsName，避免出现两份互相不一致的 SAN。
  $sanItems = @(@('localhost', $env:COMPUTERNAME) | ForEach-Object { "DNS=$_" }) +
    @($IpAddresses | ForEach-Object { "IPAddress=$_" })
  $leaf = New-SelfSignedCertificate `
    -Type SSLServerAuthentication `
    -Subject 'CN=Torn Workbench LAN Server' -FriendlyName 'Torn Workbench LAN Server' `
    -Signer $root `
    -TextExtension @(('2.5.29.17={text}' + ($sanItems -join '&'))) `
    -KeyExportPolicy Exportable -KeyUsage DigitalSignature, KeyEncipherment `
    -KeyLength 2048 -HashAlgorithm SHA256 `
    -NotAfter (Get-Date).AddYears(3) -CertStoreLocation $store
  $created += $leaf

  # SAN 必须真的带上这些地址，否则手机端会报证书名称不匹配——生成后立刻自检
  $san = ($leaf.Extensions | Where-Object { $_.Oid.Value -eq '2.5.29.17' } | Select-Object -First 1).Format($true)
  foreach ($ip in $IpAddresses) {
    if (-not $san -or -not ($san -match [regex]::Escape($ip))) { throw "服务器证书的 SAN 里没有 $ip（实际：$san）" }
  }

  New-Item -ItemType Directory -Force -Path $certDir | Out-Null
  Export-Certificate -Cert $root -FilePath (Join-Path $certDir 'ca.cer') | Out-Null
  $passphrase = -join (1..32 | ForEach-Object { '{0:x}' -f (Get-Random -Maximum 16) })
  Export-PfxCertificate -Cert $leaf -FilePath $pfxPath -Password (ConvertTo-SecureString -String $passphrase -AsPlainText -Force) | Out-Null
  Set-Content -Path (Join-Path $certDir 'server-passphrase.txt') -Value $passphrase -NoNewline -Encoding Ascii
} finally {
  foreach ($cert in $created) {
    Remove-PrivateKey $cert
    Remove-Item ("Cert:\CurrentUser\My\{0}" -f $cert.Thumbprint) -ErrorAction SilentlyContinue
  }
}

Write-Host '已生成（.certs/ 已 gitignore，不要外传）：'
Get-ChildItem $certDir | ForEach-Object { Write-Host ('  {0,-24} {1,7} 字节' -f $_.Name, $_.Length) }
Write-Host "服务器证书适用的地址（有效期到 $($leaf.NotAfter.ToString('yyyy-MM-dd'))）：$san"
Write-Host '下一步：把 .certs\ca.cer 传到手机并安装为 CA 证书，然后运行  node scripts/serve-pwa.mjs'
