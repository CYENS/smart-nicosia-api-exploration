param(
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$PreviewArgs
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$WslRepo = (& wsl wslpath -a ($RepoRoot -replace '\\', '/')).Trim()
if (-not $WslRepo) {
    throw "Could not translate $RepoRoot to a WSL path."
}

& wsl bash "$WslRepo/deploy/preview.sh" @PreviewArgs
exit $LASTEXITCODE
