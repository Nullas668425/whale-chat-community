param([switch]$Verify, [string]$OutputDirectory)

$ErrorActionPreference = 'Stop'
if (-not $OutputDirectory) { $OutputDirectory = Join-Path $PSScriptRoot 'dist' }
$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$compiler = Join-Path $framework 'csc.exe'
$wpf = Join-Path $framework 'WPF'
$assets = Join-Path (Split-Path -Parent $PSScriptRoot) 'public'
$nestAssets = Join-Path (Split-Path -Parent $PSScriptRoot) 'client-assets\nest'
$output = [IO.Path]::GetFullPath($OutputDirectory)
New-Item -ItemType Directory -Path $output -Force | Out-Null
$nestPage = Join-Path $output 'whale_nest.html'
& (Join-Path $nestAssets 'prepare.ps1') -OutputPage $nestPage

$sdkVersion = '1.0.3719.77'
$webViewSdk = Join-Path $env:LOCALAPPDATA "WhaleChat\build-cache\webview2-$sdkVersion"
$webViewLib = Join-Path $webViewSdk 'lib\net462'
if (-not (Test-Path -LiteralPath (Join-Path $webViewLib 'Microsoft.Web.WebView2.Wpf.dll'))) {
    New-Item -ItemType Directory -Path $webViewSdk -Force | Out-Null
    $sdkArchive = Join-Path $webViewSdk 'sdk.zip'
    curl.exe -fsSL --retry 2 "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$sdkVersion/microsoft.web.webview2.$sdkVersion.nupkg" -o $sdkArchive
    if ($LASTEXITCODE -ne 0) { throw 'Could not download the Microsoft WebView2 SDK.' }
    Expand-Archive -LiteralPath $sdkArchive -DestinationPath $webViewSdk -Force
}
$webViewResources = @()
$webViewReferences = @()
foreach ($library in 'Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.Wpf.dll') {
    $location = Join-Path $webViewLib $library
    $webViewResources += "/resource:$location,$library"
    $webViewReferences += "/r:$location"
}
foreach ($architecture in 'x64','x86','arm64') {
    $location = Join-Path $webViewSdk "runtimes\win-$architecture\native\WebView2Loader.dll"
    $webViewResources += "/resource:$location,WebView2Loader.$architecture.dll"
}

$icon = Join-Path $output 'WhaleChat.ico'
$png = [IO.File]::ReadAllBytes((Join-Path $assets 'icon-192.png'))
$stream = [IO.File]::Create($icon)
$writer = [IO.BinaryWriter]::new($stream)
try {
    $writer.Write([uint16]0)
    $writer.Write([uint16]1)
    $writer.Write([uint16]1)
    $writer.Write([byte]192)
    $writer.Write([byte]192)
    $writer.Write([byte]0)
    $writer.Write([byte]0)
    $writer.Write([uint16]1)
    $writer.Write([uint16]32)
    $writer.Write([uint32]$png.Length)
    $writer.Write([uint32]22)
    $writer.Write($png)
} finally { $writer.Dispose() }

$application = Join-Path $output 'WhaleChatCommunity.exe'
$applicationInputs = @('Program.cs', 'ChatClient.cs', 'HttpsCompatibilityProxy.cs', 'MainWindow.cs', 'Profiles.cs', 'ChatImages.cs', 'ChatVoice.cs', 'MicrophoneRecorder.cs', 'WhaleNest.cs', 'WebViewRuntime.cs', 'Community.cs', 'WhaleManagement.cs') | ForEach-Object { Join-Path $PSScriptRoot $_ }
$wpfReferences = @('PresentationCore.dll', 'PresentationFramework.dll', 'WindowsBase.dll', 'UIAutomationTypes.dll') | ForEach-Object { '/r:' + (Join-Path $wpf $_) }
& $compiler /nologo /optimize+ /target:winexe /platform:anycpu /utf8output "/win32icon:$icon" "/out:$application" $wpfReferences /r:System.Xaml.dll /r:System.Net.Http.dll /r:System.Web.Extensions.dll /r:System.Security.dll /r:System.Drawing.dll "/resource:$(Join-Path $assets 'whale.jpg'),whale.jpg" "/resource:$(Join-Path $assets 'icon-192.png'),icon.png" "/resource:$nestPage,whale_nest.html" $webViewReferences $webViewResources $applicationInputs
if ($LASTEXITCODE -ne 0) { throw 'Windows 应用编译失败。' }

$installer = Join-Path $output 'WhaleChatCommunity-Setup.exe'
& $compiler /nologo /optimize+ /target:winexe /platform:anycpu /utf8output "/win32icon:$icon" "/out:$installer" /r:System.Windows.Forms.dll /r:System.Drawing.dll "/resource:$application,WhaleChatCommunity.exe" (Join-Path $PSScriptRoot 'Setup.cs')
if ($LASTEXITCODE -ne 0) { throw 'Windows 安装包编译失败。' }

if ($Verify) {
    $check = Start-Process -FilePath $installer -ArgumentList '--verify-package' -PassThru -Wait -WindowStyle Hidden
    if ($check.ExitCode -ne 0) { throw '安装包自检失败。' }
}

Get-Item -LiteralPath $application, $installer | Select-Object FullName, Length
