[CmdletBinding()]
param(
    [string]$AndroidSdk = $env:ANDROID_SDK_ROOT,
    [string]$JavaHome = $env:JAVA_HOME,
    [string]$OutputDirectory
)

$ErrorActionPreference = 'Stop'
if (-not $OutputDirectory) { $OutputDirectory = Join-Path $PSScriptRoot 'build' }
if (-not $AndroidSdk) { $AndroidSdk = $env:ANDROID_HOME }
if (-not $AndroidSdk) { $AndroidSdk = Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
if (-not $JavaHome) { throw 'Set JAVA_HOME or pass -JavaHome for a JDK 17+ installation.' }

$platform = Get-ChildItem -LiteralPath (Join-Path $AndroidSdk 'platforms') -Directory |
    Where-Object { $_.Name -match '^android-(\d+)(?:\.(\d+))?$' -and [int]$Matches[1] -ge 35 } |
    Sort-Object { [version]($_.Name.Substring(8) + '.0') } -Descending | Select-Object -First 1
$buildTools = Get-ChildItem -LiteralPath (Join-Path $AndroidSdk 'build-tools') -Directory |
    Where-Object { $_.Name -match '^\d+\.\d+\.\d+$' -and (Test-Path -LiteralPath (Join-Path $_.FullName 'aapt2.exe')) } |
    Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
if (-not $platform -or -not $buildTools) { throw 'Install Android SDK Platform 35+ and corresponding Build-Tools.' }

function Run-WhaleBuildTool([string]$Program, [string[]]$Arguments) {
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Build tool failed ($LASTEXITCODE): $(Split-Path -Leaf $Program)" }
}

$java = Join-Path $JavaHome 'bin\java.exe'
$javac = Join-Path $JavaHome 'bin\javac.exe'
$jar = Join-Path $JavaHome 'bin\jar.exe'
$keytool = Join-Path $JavaHome 'bin\keytool.exe'
$aapt = Join-Path $buildTools.FullName 'aapt2.exe'
$zipalign = Join-Path $buildTools.FullName 'zipalign.exe'
$d8 = Join-Path $buildTools.FullName 'lib\d8.jar'
$signer = Join-Path $buildTools.FullName 'lib\apksigner.jar'
$androidJar = Join-Path $platform.FullName 'android.jar'
$manifestPath = Join-Path $PSScriptRoot 'src\AndroidManifest.xml'
[xml]$manifest = Get-Content -LiteralPath $manifestPath -Raw
$version = $manifest.DocumentElement.GetAttribute('versionName', 'http://schemas.android.com/apk/res/android')
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid APK version in AndroidManifest.xml.' }
$apkName = "WhaleChatCommunity-Android-$version.apk"
$out = New-Item -ItemType Directory -Path $OutputDirectory -Force
$stage = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ('whale-android-build-' + [guid]::NewGuid().ToString('N')))
$secretEnvironment = 'WHALE_ANDROID_LOCAL_SIGNING_PASSWORD'
$oldSignPass = [Environment]::GetEnvironmentVariable($secretEnvironment)

try {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'src') -Destination $stage.FullName -Recurse
    $nestAssets = Join-Path (Split-Path -Parent $PSScriptRoot) 'client-assets\nest'
    $nestPage = Join-Path $stage.FullName 'src\res\raw\whale_nest.html'
    & (Join-Path $nestAssets 'prepare.ps1') -OutputPage $nestPage
    $generated = New-Item -ItemType Directory -Path (Join-Path $stage.FullName 'generated')
    $classes = New-Item -ItemType Directory -Path (Join-Path $stage.FullName 'classes')
    $dexOutput = New-Item -ItemType Directory -Path (Join-Path $stage.FullName 'dex')
    $resources = Join-Path $stage.FullName 'resources.zip'
    $unsigned = Join-Path $stage.FullName 'unsigned.apk'
    $aligned = Join-Path $stage.FullName 'aligned.apk'
    $classesJar = Join-Path $stage.FullName 'classes.jar'
    $stagingApk = Join-Path $stage.FullName $apkName
    Run-WhaleBuildTool $aapt @('compile', '--dir', (Join-Path $stage.FullName 'src\res'), '-o', $resources)
    Run-WhaleBuildTool $aapt @('link', '-I', $androidJar, '--manifest', (Join-Path $stage.FullName 'src\AndroidManifest.xml'), '--java', $generated.FullName, '-o', $unsigned, $resources)
    $sourceFiles = Get-ChildItem -LiteralPath (Join-Path $stage.FullName 'src\java'),$generated.FullName -Recurse -File -Filter '*.java' | Select-Object -ExpandProperty FullName
    Run-WhaleBuildTool $javac (@('-encoding', 'UTF-8', '--release', '8', '-classpath', $androidJar, '-d', $classes.FullName) + $sourceFiles)
    Run-WhaleBuildTool $jar @('--create', '--file', $classesJar, '-C', $classes.FullName, '.')
    Run-WhaleBuildTool $java @('-cp', $d8, 'com.android.tools.r8.D8', '--min-api', '26', '--lib', $androidJar, '--output', $dexOutput.FullName, $classesJar)
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [IO.Compression.ZipFile]::Open($unsigned, [IO.Compression.ZipArchiveMode]::Update)
    try {
        foreach ($dex in Get-ChildItem -LiteralPath $dexOutput.FullName -Filter '*.dex' -File) {
            [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $dex.FullName, $dex.Name, [IO.Compression.CompressionLevel]::Optimal)
        }
    } finally { $archive.Dispose() }
    Run-WhaleBuildTool $zipalign @('-f', '4', $unsigned, $aligned)

    $signingDir = New-Item -ItemType Directory -Path (Join-Path $PSScriptRoot '.signing') -Force
    $signingKey = Join-Path $signingDir.FullName 'whale-local.p12'
    $passwordFile = Join-Path $signingDir.FullName 'local-password.txt'
    if (-not (Test-Path -LiteralPath $signingKey) -and -not (Test-Path -LiteralPath $passwordFile)) {
        $bytes = [byte[]]::new(32)
        $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
        try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
        $password = [Convert]::ToBase64String($bytes)
        New-Item -ItemType File -Path $passwordFile -Value $password | Out-Null
    }
    if (-not (Test-Path -LiteralPath $passwordFile)) { throw 'The existing Android signing key needs its original password file.' }
    [Environment]::SetEnvironmentVariable($secretEnvironment, (Get-Content -LiteralPath $passwordFile -Raw).Trim())
    if (-not (Test-Path -LiteralPath $signingKey)) {
        Run-WhaleBuildTool $keytool @('-genkeypair', '-keystore', $signingKey, '-storetype', 'PKCS12', '-storepass:env', $secretEnvironment,
            '-alias', 'whale-local', '-keyalg', 'RSA', '-keysize', '3072', '-validity', '10000', '-dname', 'CN=Whale Chat Community Release')
    }
    Run-WhaleBuildTool $java @('-jar', $signer, 'sign', '--ks', $signingKey, '--ks-key-alias', 'whale-local', '--ks-pass', ('env:' + $secretEnvironment),
        '--out', $stagingApk, $aligned)
    Run-WhaleBuildTool $java @('-jar', $signer, 'verify', '--verbose', $stagingApk)
    Run-WhaleBuildTool $zipalign @('-c', '4', $stagingApk)
    $apk = Join-Path $out.FullName $apkName
    Copy-Item -LiteralPath $stagingApk -Destination $apk -Force
    Write-Output "APK: $apk"
} finally {
    [Environment]::SetEnvironmentVariable($secretEnvironment, $oldSignPass)
    $checkedStage = (Resolve-Path -LiteralPath $stage.FullName).Path
    $temporaryRoot = [IO.Path]::GetTempPath().TrimEnd('\') + '\'
    if ($checkedStage.StartsWith($temporaryRoot, [StringComparison]::OrdinalIgnoreCase) -and
            (Split-Path -Leaf $checkedStage) -match '^whale-android-build-[0-9a-f]{32}$') {
        Remove-Item -LiteralPath $checkedStage -Recurse -Force
    }
}
