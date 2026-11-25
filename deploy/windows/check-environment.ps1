$ErrorActionPreference = 'Stop'

Write-Host 'Windows Agent prerequisite check (read-only)'
try {
    $os = Get-CimInstance Win32_OperatingSystem
    Write-Host ("OS: {0}; version: {1}; architecture: {2}" -f $os.Caption, $os.Version, $os.OSArchitecture)
} catch {
    Write-Host 'CHECK: OS details could not be queried.'
}

$missing = $false
foreach ($name in @('node', 'pnpm', 'git', 'php', 'codex')) {
    $command = Get-Command $name -ErrorAction SilentlyContinue
    if ($null -eq $command) {
        Write-Host "CHECK: $name not found in PATH"
        $missing = $true
    } else {
        Write-Host "OK: $name available"
    }
}

if (Test-Path '.env.agent') {
    Write-Host 'OK: .env.agent exists; values omitted.'
} else {
    Write-Host 'CHECK: create .env.agent from config/examples/agent.env.example.'
    $missing = $true
}

Write-Host 'Codex login, permissions, sandbox, browser behavior, and WSS require separate PoC tests.'
if ($missing) { exit 1 }
exit 0
