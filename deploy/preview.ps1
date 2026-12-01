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

$EscapedArgs = ($PreviewArgs | ForEach-Object { "'" + ($_ -replace "'", "'\''") + "'" }) -join " "
$Cmd = "PREVIEW_REPO_ROOT='$WslRepo' bash -s -- $EscapedArgs < <(tr -d '\r' < '$WslRepo/deploy/preview.sh')"
& wsl bash -c $Cmd
exit $LASTEXITCODE
