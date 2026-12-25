param([string]$Workspace=$PSScriptRoot,[switch]$NoShortcut,[switch]$NoStart)
$ErrorActionPreference='Stop'
$runtime=Join-Path $env:LOCALAPPDATA 'RelayDesk'
$workspacePath=(Resolve-Path -LiteralPath $Workspace).ProviderPath
if(!(Test-Path -LiteralPath $workspacePath -PathType Container) -or $workspacePath -eq [IO.Path]::GetPathRoot($workspacePath)){throw 'Choose one workspace directory.'}
$files='app.js','index.html','style.css','server.cjs','data.cjs','collector.cjs','claude.cjs','jobs.cjs','route-guard.cjs','SECURITY.md','README.md','RelayDesk.ps1'
foreach($file in $files){
 $item=Get-Item -LiteralPath (Join-Path $PSScriptRoot $file)
 if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Unexpected linked source.'}
}
$script=Join-Path $runtime 'RelayDesk.ps1'
if(Test-Path -LiteralPath $runtime){
 if((Get-Item -LiteralPath $runtime).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Unsafe destination.'}
 if(!(Test-Path (Join-Path $runtime 'workspace.json'))){throw 'Destination is not a managed install.'}
 if((Get-ChildItem -LiteralPath $runtime -Force | Where-Object {$_.Attributes -band [IO.FileAttributes]::ReparsePoint})){throw 'Linked runtime file detected.'}
 if((Test-Path (Join-Path $runtime 'route.ready')) -or (Test-Path (Join-Path $runtime 'private.json')) -or (Test-Path (Join-Path $runtime 'cleanup.pending'))){throw 'Use Off before updating.'}
 if([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()|Where-Object {$_.Port -in 49321,49322}){throw 'Stop RelayDesk before updating.'}
}else{
 $null=New-Item -ItemType Directory -Path $runtime
}
$me=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
& "$env:SystemRoot\System32\icacls.exe" $runtime /inheritance:r /grant:r ("*"+$me+":(OI)(CI)F") '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
if($LASTEXITCODE -ne 0){throw 'Could not set private file permissions.'}
foreach($file in $files){
 $from=Join-Path $PSScriptRoot $file
 $to=Join-Path $runtime $file
 Copy-Item -LiteralPath $from -Destination $to -Force
 if((Get-FileHash -LiteralPath $from).Hash -ne (Get-FileHash -LiteralPath $to).Hash){throw "Copy verification failed for $file"}
}
# Keep the projects chosen in the menu. Naming a workspace here starts the list again with only that one.
$config=Join-Path $runtime 'workspace.json'
$keep=$false
if(!$PSBoundParameters.ContainsKey('Workspace') -and (Test-Path -LiteralPath $config)){$keep=@(([IO.File]::ReadAllText($config)|ConvertFrom-Json).projects).Where({$_}).Count -gt 0}
if(!$keep){
 $name=Split-Path -Leaf $workspacePath
 if($workspacePath.TrimEnd('\') -eq $PSScriptRoot){$name='Unify'}
 [IO.File]::WriteAllText($config,(@{projects=@(@{name=$name;path=$workspacePath})}|ConvertTo-Json -Compress -Depth 4),[Text.UTF8Encoding]::new($false))
}
$ps=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if(!$NoShortcut){
 $link=(New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) 'RelayDesk.lnk'))
 $link.TargetPath=$ps
 $link.Arguments='-NoProfile -ExecutionPolicy RemoteSigned -File "'+$script+'"'
 $link.WorkingDirectory=$runtime
 $link.Description='Manage the local RelayDesk dashboard'
 $link.Save()
}
if(!$NoStart){
 & $ps -NoProfile -ExecutionPolicy RemoteSigned -File $script -Action Init
 if($LASTEXITCODE -ne 0){throw 'Local startup failed.'}
 Write-Output 'Ready on http://127.0.0.1:49321'
}
