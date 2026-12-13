$ErrorActionPreference = 'Stop'
$toolFolder = Join-Path $PSScriptRoot '.tools'
$version = '4.14.0'
$package = Join-Path $toolFolder "roslyn-$version.zip"
$compiler = Join-Path $toolFolder "roslyn-$version"
$sha256 = '941A9CF3EA618D88D01A3DD6B1A45A06BCF07716A9F81CE4031CAA3EDD24A845'
New-Item -ItemType Directory -Path $toolFolder -Force | Out-Null
if (-not (Test-Path -LiteralPath $package)) {
    $address = "https://api.nuget.org/v3-flatcontainer/microsoft.net.compilers.toolset/$version/microsoft.net.compilers.toolset.$version.nupkg"
    Invoke-WebRequest -UseBasicParsing -Uri $address -OutFile $package
}
if ((Get-FileHash -LiteralPath $package -Algorithm SHA256).Hash -ne $sha256) {
    throw 'The Roslyn package SHA-256 does not match the pinned compiler.'
}
Expand-Archive -LiteralPath $package -DestinationPath $compiler -Force
Get-Item -LiteralPath (Join-Path $compiler 'tasks\net472\csc.exe')
