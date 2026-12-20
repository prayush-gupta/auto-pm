$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot
Add-Type -AssemblyName System.Security
# The browser workspace still uses the legacy protected settings for its bridge key and model.
$settings=Get-Content -Raw (Join-Path $root '.state/desktop/settings.json') | ConvertFrom-Json
function LocalPassword($name){
 $key=ConvertTo-SecureString ((Get-Content -Raw (Join-Path $root ('.state/journey/'+$name+'.dpapi'))).Trim())
 return ([System.Net.NetworkCredential]::new('',$key)).Password
}
$env:REVIEWER_PASSWORD=LocalPassword 'reviewer'
$env:AGENT_PASSWORD=LocalPassword 'agent'
$env:WORKSPACE_BRIDGE_KEY=[Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($settings.WebhookSecret),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))
$env:CHAT_MODEL=$settings.Model
$ragRoot=Join-Path (Split-Path $root) 'Auto-RAG'
if(-not (Test-Path -LiteralPath $ragRoot)){ $ragRoot=Join-Path $root '..\Auto-RAG' }
$ragResolved=Resolve-Path -LiteralPath $ragRoot -ErrorAction SilentlyContinue
if($ragResolved){ $env:AUTO_RAG_ROOT=$ragResolved.Path }
$env:AUTO_PM_RAG_CORPUS=Join-Path $root '.state\rag-corpus'
New-Item -ItemType Directory -Force -Path $env:AUTO_PM_RAG_CORPUS | Out-Null
try {
 Get-Content -Raw (Join-Path $PSScriptRoot 'schema.sql') | docker exec -i auto-pm-journey-postgres-1 psql -q -X -v ON_ERROR_STOP=1 -U postgres -d auto_pm_journey
 if($LASTEXITCODE){throw 'Workspace schema failed'}
 Get-Content -Raw (Join-Path $PSScriptRoot 'trace-schema.sql') | docker exec -i auto-pm-journey-postgres-1 psql -q -X -v ON_ERROR_STOP=1 -U postgres -d auto_pm_journey
 if($LASTEXITCODE){throw 'Journey trace schema failed'}
 docker compose -f (Join-Path $PSScriptRoot 'compose.yaml') up -d
 if($LASTEXITCODE){throw 'Workspace start failed'}
 $helperService=Get-Service -Name AutoPMHostServices -ErrorAction SilentlyContinue
 $python=Get-Command python -ErrorAction SilentlyContinue
 if($helperService){
  if($helperService.Status -ne 'Running'){Start-Service -Name AutoPMHostServices}
 }elseif($python){
  Start-Process -FilePath $python.Source -ArgumentList @((Join-Path $root 'tools\stack_control.py')) -WorkingDirectory $root -WindowStyle Hidden
  if($env:AUTO_RAG_ROOT){
   Start-Process -FilePath $python.Source -ArgumentList @((Join-Path $root 'tools\rag_index.py'),'--serve') -WorkingDirectory $root -WindowStyle Hidden
  }
 }
}finally{Remove-Item Env:REVIEWER_PASSWORD,Env:AGENT_PASSWORD,Env:WORKSPACE_BRIDGE_KEY,Env:CHAT_MODEL -ErrorAction SilentlyContinue}
