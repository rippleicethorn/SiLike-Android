# Refreshes app/src/main/assets/silike from the official silike web version (https://run.silike.app/).
#
#   pwsh tools/fetch-shell-assets.ps1
#
# Updates the Apache-2.0 web shell files in app/src/main/assets/silike from the official web version
# (https://run.silike.app/). Note: the runtime, system image and sample IPAs are already bundled next to
# them and this script does not touch those, nor two local fixes in the shell JS: gpu.js (per-entry binding
# lookup: declaredBindings(wgsl, entryName, visibility)) and silike.js (repairIpa: stores zero-length DEFLATE
# entries the runtime rejects). Check that a refreshed copy still has both before replacing the assets.
param(
    [string]$Origin = 'https://run.silike.app',
    [string]$Destination = (Join-Path $PSScriptRoot '..\app\src\main\assets\silike')
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# Only files served under the origin root. The worker scripts image_fetch.js and bundle_fetch.js are
# served per runtime revision (runtime/<id>/...) and are cached by the app on first launch like the
# rest of the runtime.
$files = @(
    'silike.js', 'preparation.js', 'prepare_image.js', 'resume_image.js', 'storage.js', 'gpu.js',
    'media.js', 'home.js', 'glass.js', 'icons.js', 'silike.css',
    'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'
)

New-Item -ItemType Directory -Force -Path $Destination | Out-Null

foreach ($name in $files) {
    $url = "$Origin/$name"
    $target = Join-Path $Destination $name
    Invoke-WebRequest -Uri $url -OutFile $target -UseBasicParsing
    Write-Output ("{0,-22} {1,8} bytes" -f $name, (Get-Item $target).Length)
}

# index.html: the official document without its analytics beacon (the app is offline-first and
# reports nothing to Cloudflare).
$html = (Invoke-WebRequest -Uri "$Origin/" -UseBasicParsing).Content
$html = [regex]::Replace($html, '(?s)\s*<script[^>]*static\.cloudflareinsights\.com.*?</script>', '')
if ($html -notmatch 'silike\.js') { throw 'index.html did not reference silike.js; refusing to write it.' }
$utf8NoBom = [System.Text.UTF8Encoding]::new($false)
[System.IO.File]::WriteAllText((Join-Path $Destination 'index.html'), $html, $utf8NoBom)
Write-Output ("{0,-22} {1,8} bytes" -f 'index.html', (Get-Item (Join-Path $Destination 'index.html')).Length)