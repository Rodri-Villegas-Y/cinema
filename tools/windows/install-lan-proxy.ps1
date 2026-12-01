<#
.SYNOPSIS
  Runs tools/lan-proxy.mjs automatically at logon and opens its firewall port.

.DESCRIPTION
  Windows + Docker Desktop only publishes the Cinema port on localhost, so a
  Smart TV cannot reach it. lan-proxy.mjs listens on the LAN and forwards to
  that localhost port. This script registers it as a Scheduled Task that
  starts at logon (and restarts on failure) and adds an inbound firewall rule
  for the proxy port. Run it from an ELEVATED PowerShell.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools\windows\install-lan-proxy.ps1
  powershell -ExecutionPolicy Bypass -File tools\windows\install-lan-proxy.ps1 -ListenPort 8083 -TargetPort 8082
  powershell -ExecutionPolicy Bypass -File tools\windows\install-lan-proxy.ps1 -Uninstall
#>
[CmdletBinding()]
param(
  [int]$ListenPort = 8083,
  [int]$TargetPort = 8082,
  [string]$TaskName = 'Cinema LAN proxy',
  [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$RuleName = "$TaskName (TCP $ListenPort)"

$principal = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Run this script from an elevated (Administrator) PowerShell.'
}

if ($Uninstall) {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  Get-NetFirewallRule -DisplayName "$TaskName*" -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  Write-Host "Removed task '$TaskName' and its firewall rule."
  return
}

$node = (Get-Command node.exe -ErrorAction Stop).Source
$script = (Resolve-Path (Join-Path $PSScriptRoot '..\lan-proxy.mjs')).Path

$action = New-ScheduledTaskAction -Execute $node `
  -Argument "`"$script`" $ListenPort $TargetPort" `
  -WorkingDirectory (Split-Path $script)
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet `
  -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
$taskPrincipal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger `
  -Settings $settings -Principal $taskPrincipal -Force | Out-Null

# Private + Domain only: never expose the proxy on a Public network profile.
Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName $RuleName -Direction Inbound -Action Allow `
  -Protocol TCP -LocalPort $ListenPort -Profile Private,Domain | Out-Null

Start-ScheduledTask -TaskName $TaskName
Write-Host "Installed '$TaskName': http://0.0.0.0:$ListenPort -> 127.0.0.1:$TargetPort (starts at logon)."
Write-Host "Open http://<this-PC-LAN-IP>:$ListenPort on the TV. Check the IP with: ipconfig"
