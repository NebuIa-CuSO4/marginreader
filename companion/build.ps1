param([Parameter(Mandatory=$true)][string]$Sdk)
$ErrorActionPreference = 'Stop'
$tools = "$Sdk/tools/android-15"
$platform = "$Sdk/platform-35_r02/android-35/android.jar"
$libs = @("$Sdk/core-3.5.3.jar","$Sdk/okhttp-3.14.9.jar","$Sdk/okio-1.17.2.jar")
$root = Split-Path $PSScriptRoot
$version = (Get-Content "$root/package.json" -Raw -Encoding UTF8 | ConvertFrom-Json).version
$v = [version]$version
$code = $v.Major*100000 + $v.Minor*100 + $v.Build
$tmp = Join-Path $Sdk ([guid]::NewGuid().ToString())
$apk = "$Sdk/Margin-Android-$version.apk"
function Check-ExitCode { if ($LASTEXITCODE) { throw "Build failed with exit $LASTEXITCODE" } }
New-Item -ItemType Directory -Path "$tmp/classes","$tmp/dex" | Out-Null
New-Item -ItemType Directory -Path "$tmp/res/drawable-xxxhdpi" | Out-Null
Copy-Item -LiteralPath "$root/resources/icon.png" -Destination "$tmp/res/drawable-xxxhdpi/icon.png"
& "$tools/aapt2.exe" compile --dir "$tmp/res" -o "$tmp/res.zip"
Check-ExitCode
Push-Location $root
try {
    node companion/build-ui.mjs "$tmp/assets"
    Check-ExitCode
} finally { Pop-Location }
& "$tools/aapt2.exe" link -A "$tmp/assets" -I $platform "$tmp/res.zip" --manifest "$PSScriptRoot/AndroidManifest.xml" -o "$tmp/raw.apk" --min-sdk-version 26 --target-sdk-version 35 --version-code $code --version-name $version
Check-ExitCode
$sources = (Get-ChildItem -Path $PSScriptRoot -Filter "*.java").FullName
javac -encoding UTF-8 -source 8 -target 8 -classpath "$platform;$($libs -join ';')" -d "$tmp/classes" @sources
Check-ExitCode
jar cf "$tmp/classes.jar" -C "$tmp/classes" .
Check-ExitCode
java -cp "$tools/lib/d8.jar" com.android.tools.r8.D8 --min-api 26 --lib $platform --output "$tmp/dex" "$tmp/classes.jar" @libs
Check-ExitCode
jar uf "$tmp/raw.apk" -C "$tmp/dex" classes.dex
Check-ExitCode
& "$tools/zipalign.exe" -f 4 "$tmp/raw.apk" "$tmp/aligned.apk"
Check-ExitCode
$store = "$env:USERPROFILE/.android/margin-companion.p12"
New-Item -ItemType Directory -Path "$env:USERPROFILE/.android" -Force | Out-Null
if (!(Test-Path "$store.dpapi")) {
    if (Test-Path $store) { throw 'Restore the signing password first' }
    $bytes = New-Object byte[] 32
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    ConvertTo-SecureString ([Convert]::ToBase64String($bytes)) -AsPlainText -Force | ConvertFrom-SecureString | Set-Content "$store.dpapi"
}
$secret = Get-Content "$store.dpapi" | ConvertTo-SecureString
$env:MARGIN_SIGN_PASS = (New-Object System.Net.NetworkCredential('margin',$secret)).Password
try {
    if (!(Test-Path $store)) {
        keytool -genkeypair -keystore $store -keyalg RSA -keysize 3072 -validity 10000 -alias margin -dname "CN=Margin Companion" -storepass:env MARGIN_SIGN_PASS -keypass:env MARGIN_SIGN_PASS
        Check-ExitCode
    }
    java -jar "$tools/lib/apksigner.jar" sign --ks $store --ks-pass env:MARGIN_SIGN_PASS --out $apk "$tmp/aligned.apk"
    Check-ExitCode
} finally { Remove-Item Env:MARGIN_SIGN_PASS }
java -jar "$tools/lib/apksigner.jar" verify --verbose $apk
Check-ExitCode
& "$tools/aapt2.exe" dump badging $apk | Select-Object -First 13
if ((Resolve-Path $tmp).Path.StartsWith((Resolve-Path $Sdk).Path + '\')) { Remove-Item -LiteralPath $tmp -Recurse -Force }
