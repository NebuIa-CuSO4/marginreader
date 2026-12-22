# Requires PowerShell 7. The signing key stays in the publisher's Windows profile.
param([switch]$Initialize)
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot
$secret=Join-Path $env:USERPROFILE '.android/margin-update-key.dpapi'
$key=[Security.Cryptography.RSA]::Create(3072)
if (!(Test-Path -LiteralPath $secret)) {
  if (!$Initialize -or (Test-Path "$root/src/shared/releaseKey.ts")) { throw 'Restore the publisher signing key' }
  ConvertTo-SecureString ([Convert]::ToBase64String($key.ExportPkcs8PrivateKey())) -AsPlainText -Force | ConvertFrom-SecureString | Set-Content $secret
}
$password=Get-Content $secret | ConvertTo-SecureString
$bytes=[Convert]::FromBase64String(([Net.NetworkCredential]::new('publisher',$password)).Password)
$key.ImportPkcs8PrivateKey($bytes,[ref]$null)
$pub=[Convert]::ToBase64String($key.ExportSubjectPublicKeyInfo())
if($Initialize){
  "export const releaseKey = '$pub'" | Set-Content "$root/src/shared/releaseKey.ts"
  "package com.margin.companion; final class ReleaseKey { static final String VALUE = `"$pub`"; }" | Set-Content "$root/companion/ReleaseKey.java"
  exit
}
if (!(Get-Content "$root/src/shared/releaseKey.ts" -Raw).Contains($pub) -or !(Get-Content "$root/companion/ReleaseKey.java" -Raw).Contains($pub)){throw 'Wrong signing key'}
$v=(Get-Content "$root/package.json" -Raw | ConvertFrom-Json).version
if ($v -notmatch '^\d+\.\d+\.\d+$') {throw 'Invalid version'}
$manifest=[ordered]@{version=$v}
foreach($name in @("Margin-$v-Setup.exe","Margin-Android-$v.apk")){
  $file=Get-Item "$root/release/$name"
  $manifest[$name]=@{sha256=(Get-FileHash $file.FullName).Hash.ToLowerInvariant();size=$file.Length}
}
$payload=[Text.Encoding]::UTF8.GetBytes(($manifest|ConvertTo-Json -Compress))
$signature=$key.SignData($payload,[Security.Cryptography.HashAlgorithmName]::SHA256,[Security.Cryptography.RSASignaturePadding]::Pkcs1)
@{payload=[Convert]::ToBase64String($payload);signature=[Convert]::ToBase64String($signature)} | ConvertTo-Json -Compress | Set-Content "$root/release/margin-update.json" -Encoding utf8NoBOM
$key.Dispose()
