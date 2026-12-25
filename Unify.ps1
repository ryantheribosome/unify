$ErrorActionPreference = 'Stop'
try {
    $node = Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source
    if (!$node) { $node = Join-Path $env:LOCALAPPDATA 'CodexToolkit\node\node.exe' }
    if (!(Test-Path -LiteralPath $node)) { throw 'Unify needs Node.js 24.' }
    # A Desktop shortcut does not inherit the PATH of a Codex development shell.
    $tools = @((Split-Path $node), "$env:LOCALAPPDATA\CodexToolkit\git\cmd")
    $codex = Get-AppxPackage -Name OpenAI.Codex -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($codex) { $tools += Join-Path $codex.InstallLocation 'app\resources' }
    $claude = Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\Anthropic.ClaudeCode*\claude.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($claude) { $tools += $claude.DirectoryName }
    if (Test-Path -LiteralPath "$env:LOCALAPPDATA\CodexToolkit\git\bin\bash.exe") {
        $env:CLAUDE_CODE_GIT_BASH_PATH = "$env:LOCALAPPDATA\CodexToolkit\git\bin\bash.exe"
    }
    $env:Path = ($tools -join ';') + ';' + $env:Path
    & $node (Join-Path $PSScriptRoot 'Unify.cjs')
    if ($LASTEXITCODE -ne 0) {
        $message = Get-Content -LiteralPath "$env:LOCALAPPDATA\Unify\launcher-status.txt" -Raw
        throw $message
    }
} catch {
    Add-Type -AssemblyName System.Windows.Forms
    [void][System.Windows.Forms.MessageBox]::Show($_.Exception.Message, 'Unify')
}
