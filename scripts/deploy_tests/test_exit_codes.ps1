#Requires -Version 7.4
# Exit-code test for deploy.ps1 (plan 10.4 d-2): the process exit code must equal the remote exit code
# (0 and 3) even when the remote side prints output (no output leaks into function return values).
# When invoked without -FakeSsh/-Config, compiles fake_ssh.cs and runs the full suite including ExtraSites config cases.
param([string]$FakeSsh = '', [string]$Config = '')

if ($FakeSsh -and $Config) {
    . (Join-Path $PSScriptRoot '..\..\deploy.ps1')
    $SshExe = $FakeSsh
    $SshKeygenExe = $FakeSsh
    $ConfigFile = $Config
    $Status = $true
    $NonInteractive = $true
    exit (Invoke-Main)
}

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\..\deploy.ps1')

$TestRoot = Join-Path $ScriptRoot 'scratch\deploy_tests\exit_codes'
if (Test-Path -LiteralPath $TestRoot) { Remove-SafeDirectoryRecursively $TestRoot }
[void][System.IO.Directory]::CreateDirectory($TestRoot)

$failures = 0
function Assert-True([bool]$Condition, [string]$Text) {
    if ($Condition) { Write-Host "[PASS] $Text" -ForegroundColor Green } else { Write-Host "[FAIL] $Text" -ForegroundColor Red; $failures++ }
}

$pwshExe = Join-Path $PSHOME 'pwsh.exe'
$csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$fakeExe = Join-Path $TestRoot 'fake_ssh.exe'
$cfgPath = Join-Path $TestRoot 'config.json'
$fp = 'SHA256:' + ('A' * 43)

try {
    $c = Invoke-Process -FilePath $csc -ArgumentList @('/nologo', "/out:$fakeExe", (Join-Path $PSScriptRoot 'fake_ssh.cs')) -Capture -Quiet
    if ($c.ExitCode -ne 0) { throw "csc failed: $($c.Output -join "`n")" }

    $baseCfg = [ordered]@{
        ServerHost = 'example.test'; SshUser = 'deploy'; SshPort = 22; Domain = 'soft.example.test'
        HostKeyFingerprint = $fp; DbName = 'warehouse_db'; DbUser = 'warehouse_user'
        AllowedHosts = 'soft.example.test'; AdminEmail = 'ops@farsalish.ir'
    }

    function Invoke-ExitCase([hashtable]$CfgData, [string]$FakeExit) {
        Write-Utf8LfFile $cfgPath (($CfgData | ConvertTo-Json -Depth 6) + "`n")
        $prevFp = $env:FAKE_SSH_FP; $prevEx = $env:FAKE_SSH_EXIT
        try {
            $env:FAKE_SSH_FP = $fp
            $env:FAKE_SSH_EXIT = $FakeExit
            $r = Invoke-Process -FilePath $pwshExe -ArgumentList @('-NoProfile', '-File', $PSCommandPath, '-FakeSsh', $fakeExe, '-Config', $cfgPath) -Capture -Quiet
            return $r.ExitCode
        } finally {
            $env:FAKE_SSH_FP = $prevFp
            $env:FAKE_SSH_EXIT = $prevEx
        }
    }

    Assert-True ((Invoke-ExitCase $baseCfg '0') -eq 0) 'Status without ExtraSites propagates exit code 0'
    Assert-True ((Invoke-ExitCase $baseCfg '3') -eq 3) 'Status without ExtraSites propagates exit code 3'

    $validSiteCfg = [ordered]@{}
    foreach ($k in $baseCfg.Keys) { $validSiteCfg[$k] = $baseCfg[$k] }
    $validSiteCfg['ExtraSites'] = @(@{ Name = 'portal'; Domain = 'portal.example.test'; ApiPrefixes = @('/api/public/', '/api/portal/') })
    Assert-True ((Invoke-ExitCase $validSiteCfg '0') -eq 0) 'Status with valid ExtraSites propagates exit code 0'
    Assert-True ((Invoke-ExitCase $validSiteCfg '3') -eq 3) 'Status with valid ExtraSites propagates exit code 3'

    $badNameCfg = [ordered]@{}
    foreach ($k in $baseCfg.Keys) { $badNameCfg[$k] = $baseCfg[$k] }
    $badNameCfg['ExtraSites'] = @(@{ Name = 'warehouse-app'; Domain = 'portal.example.test'; ApiPrefixes = @('/api/public/') })
    Assert-True ((Invoke-ExitCase $badNameCfg '0') -eq 1) 'Reserved ExtraSites Name exits 1 in -NonInteractive'

    $badPrefixCfg = [ordered]@{}
    foreach ($k in $baseCfg.Keys) { $badPrefixCfg[$k] = $baseCfg[$k] }
    $badPrefixCfg['ExtraSites'] = @(@{ Name = 'portal'; Domain = 'portal.example.test'; ApiPrefixes = @('/public/') })
    Assert-True ((Invoke-ExitCase $badPrefixCfg '0') -eq 1) 'Invalid ExtraSites ApiPrefixes exits 1 in -NonInteractive'

    $dupDomCfg = [ordered]@{}
    foreach ($k in $baseCfg.Keys) { $dupDomCfg[$k] = $baseCfg[$k] }
    $dupDomCfg['ExtraSites'] = @(
        @{ Name = 'portal'; Domain = 'portal.example.test'; ApiPrefixes = @('/api/public/') },
        @{ Name = 'docs'; Domain = 'portal.example.test'; ApiPrefixes = @('/api/docs/') }
    )
    Assert-True ((Invoke-ExitCase $dupDomCfg '0') -eq 1) 'Duplicate ExtraSites Domain exits 1 in -NonInteractive'
} finally {
    Remove-SafeDirectoryRecursively $TestRoot
}

Write-Host "`nFailures: $failures"
exit $(if ($failures -eq 0) { 0 } else { 1 })
