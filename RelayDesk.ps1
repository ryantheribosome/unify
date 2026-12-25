param([ValidateSet('Menu','Init','Start','Stop','Private','Off','Show','Rotate','Auto','NoAuto')][string]$Action='Menu')
$ErrorActionPreference='Stop'
$root=$PSScriptRoot
if(!(Test-Path (Join-Path $root 'workspace.json'))){throw 'Use Install.ps1 first. The launcher runs only from the private runtime directory.'}
$node="$env:LOCALAPPDATA\CodexToolkit\node\node.exe"
if(Test-Path "$env:ProgramFiles\nodejs\node.exe"){$node="$env:ProgramFiles\nodejs\node.exe"}
$ts="$env:ProgramFiles\Tailscale\tailscale.exe"
$uri='http://127.0.0.1:49321'
$loginFile=Join-Path $root 'login.json'
$secretFile=Join-Path $root 'login.dpapi'
$routeFile=Join-Path $root 'private.json'
$pidFile=Join-Path $root 'server.pid'
$startup=Join-Path ([Environment]::GetFolderPath('Startup')) 'RelayDesk.lnk'
$utf8=[Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Security

$ready=Join-Path $root 'route.ready'
$lease=Join-Path $root 'route.lease'
$pending=Join-Path $root 'cleanup.pending'
$privateUri='http://127.0.0.1:49322'
$entry=Join-Path $root 'server.cjs'
$projectFile=Join-Path $root 'workspace.json'
function Get-RelayDeskListeners {
 $tcp=[Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
 if(!($tcp | Where-Object { $_.Port -in 49321,49322 })){return}
 Get-NetTCPConnection -State Listen -ErrorAction Stop | Where-Object { $_.LocalPort -in 49321,49322 }
}
function Test-RelayDeskProcess($Proc) {
 if(!$Proc -or $Proc.ExecutablePath -ine $node){return $false}
 $exact='(?i)^(?:"[^"]+"|\S+)\s+"'+[regex]::Escape($entry)+'"(?:\s+--private)?\s*$'
 return ($Proc.CommandLine -match $exact)
}
function Get-RelayDeskProcess {
 # Recover from a missing or corrupt pid by checking the actual listener and executable.
 $owners=@(Get-RelayDeskListeners)
 $mine=$null
 foreach($row in $owners){
 $p=Get-CimInstance Win32_Process -Filter ("ProcessId="+[int]$row.OwningProcess) -ErrorAction Stop
 if(!(Test-RelayDeskProcess $p) -or $row.LocalAddress -ne '127.0.0.1' -or ($mine -and $p.ProcessId -ne $mine.ProcessId)){
 throw "Port $($row.LocalPort) belongs to an unverified process (PID $($row.OwningProcess)). No process was killed."
 }
 $mine=$p
 }
 return $mine
}
function Stop-VerifiedServer {
 $procs=@(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction Stop | Where-Object { Test-RelayDeskProcess $_ })
 foreach($p in $procs){
 $handle=Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue
 if(!$handle){continue}
 $null=$handle.Handle
 $fresh=Get-CimInstance Win32_Process -Filter ("ProcessId="+$p.ProcessId)
 if(!(Test-RelayDeskProcess $fresh) -or $fresh.CreationDate -ne $p.CreationDate){throw 'Server identity changed. Stop was not confirmed.'}
 $handle.Kill()
 if(!$handle.WaitForExit(5000)){throw 'Server exit was not confirmed.'}
 }
 $occupied=@(Get-RelayDeskListeners)
 if($occupied.Count){throw "Stop failed. Ports still held by PID $($occupied.OwningProcess -join ', ')."}
 if(Test-Path -LiteralPath $pidFile){Remove-Item -LiteralPath $pidFile}
}
function Get-RelayDeskServe {
 if(!(Test-Path -LiteralPath $ts)){throw 'Tailscale is unavailable. Check Serve before enabling private access.'}
 $raw=& $ts serve status --json
 if($LASTEXITCODE -ne 0 -or !$raw){throw 'Could not verify Tailscale Serve.'}
 $cfg=$raw | ConvertFrom-Json
 if(!$cfg){throw 'No Serve status received.'}
 return $cfg
}
function Get-ServeConfigs($Config){
 $Config
 if($Config.Foreground){foreach($item in $Config.Foreground.PSObject.Properties){$item.Value}}
}
function Test-RouteBusy($Config) {
 foreach($c in Get-ServeConfigs $Config){
 if($c.TCP.'8443' -or @($c.Web.PSObject.Properties | Where-Object {$_.Name -match ':8443$'}).Count -or @($c.AllowFunnel.PSObject.Properties|Where-Object {$_.Name -match ':8443$' -and $_.Value}).Count){return $true}
 }
 return $false
}
function Test-OurServe($Config,$Endpoint){
 $matched=0
 foreach($c in Get-ServeConfigs $Config){
 if(@($c.AllowFunnel.PSObject.Properties|Where-Object {$_.Name -match ':8443$' -and $_.Value}).Count){return $false}
 if(!($c.TCP.'8443' -or @($c.Web.PSObject.Properties | Where-Object {$_.Name -match ':8443$'}).Count)){continue}
 $handlers=$c.Web.$Endpoint.Handlers
 if(!$c.TCP.'8443'.HTTPS -or $handlers.'/'.Proxy -cne $privateUri -or @($handlers.PSObject.Properties).Count -ne 1){return $false}
 $matched++
 }
 return ($matched -eq 1)
}
function Disable-RelayDeskPrivate {
 # The server checks ready on each request. No startup command ever adds --private.
 $hadRoute=(Test-Path $ready) -or (Test-Path $routeFile) -or (Test-Path $pending)
 if(Test-Path $ready){Remove-Item -LiteralPath $ready -Force}
 if(Test-Path $lease){Remove-Item -LiteralPath $lease -Force;Start-Sleep -Milliseconds 1100}
 if($hadRoute){[IO.File]::WriteAllText($pending,'Verify 8443 removal',$utf8)}
 if(Test-Path $routeFile){Remove-Item -LiteralPath $routeFile -Force}
 $failure=$null
 try{
 if((Test-Path $ts) -or $hadRoute){
 $cfg=Get-RelayDeskServe
 if(Test-RouteBusy $cfg){
 $dns=Get-RelayDeskIdentity
 $hostPort=$dns.host
 if(!(Test-OurServe $cfg $hostPort)){throw 'An unrelated or changed route uses 8443. Verify it manually. It was not modified.'}
 # Only disable an exact match, never reset the tailnet configuration.
 & $ts serve --https=8443 $privateUri off | Out-Null
 if($LASTEXITCODE -ne 0){throw 'Serve removal failed.'}
 }
 if(Test-RouteBusy (Get-RelayDeskServe)){throw 'Port 8443 is still configured.'}
 }
 if(Test-Path $pending){Remove-Item -LiteralPath $pending -Force}
 }catch{
 $failure=$_.Exception.Message
 [IO.File]::WriteAllText($pending,'Verify 8443 removal',$utf8)
 }finally{Stop-VerifiedServer}
 if($failure){throw "Server stopped. External route cleanup not confirmed. $failure"}
}
function Get-RelayDeskIdentity {
 $state=& $ts status --json | ConvertFrom-Json
 if($LASTEXITCODE -ne 0){throw 'Tailscale is not ready.'}
 $dns=([string]$state.Self.DNSName).TrimEnd('.').ToLowerInvariant()
 $uid=[string]$state.Self.UserID
 $login=[string]$state.User.$uid.LoginName
 if($state.BackendState -ne 'Running' -or $dns -notmatch '^[a-z0-9-]+(\.[a-z0-9-]+)+\.ts\.net$' -or !$login.Trim() -or $state.Self.Tags.Count -gt 0){throw 'An untagged personal device with MagicDNS and an active sign-in is required.'}
 return @{host=$dns+':8443';login=$login}
}
function Assert-RelayDeskRuntime {
 if(!(Test-Path $node)){throw 'Install a patched Node.js LTS release.'}
 $ver=[version]((& $node -p 'process.versions.node') | Select-Object -Last 1)
 if($ver -lt [version]'24.24.0'){throw 'Update Node.js to at least 24.24.0.'}
 $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 $allowed=@('S-1-5-18','S-1-5-32-544',$sid)
 foreach($target in @($root,$node,$entry,$loginFile,$secretFile)){
 if(!(Test-Path -LiteralPath $target)){continue}
 if((Get-Item -LiteralPath $target).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Linked runtime files are not allowed.'}
 if($target -eq $node){continue}
 $acl=Get-Acl -LiteralPath $target
 foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
 if($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $allowed){throw "Unsafe permissions. Reinstall in a private folder."}
 }
 }
}
function Start-RelayDeskServer([switch]$PrivateMode) {
 Assert-RelayDeskRuntime
 if(!$PrivateMode -and ((Test-Path $lease) -or (Test-Path $routeFile) -or (Test-Path $ready) -or (Test-Path $pending))){
 throw 'Private state remains. Use Off before a local restart.'
 }
 if(!$PrivateMode -and (Test-Path $ts)){
 $cfg=Get-RelayDeskServe
 if(Test-RouteBusy $cfg){throw 'Private routing exists. Verify Serve and use Off before restart.'}
 }
 if(!(Test-Path $loginFile)){New-RelayDeskLogin}
 $current=Get-RelayDeskProcess
 if(!$current){
 $argsText='"'+$entry+'"'
 if($PrivateMode){$argsText+=' --private'}
 $child=Start-Process -FilePath $node -ArgumentList $argsText -WorkingDirectory $root -WindowStyle Hidden -PassThru
 try{
 for($i=0;$i -lt 35;$i++){
 Start-Sleep -Milliseconds 150
 if($child.HasExited){throw 'Server exited at startup.'}
 $listeners=@(Get-RelayDeskListeners)
 if($listeners.Count -ge (1+[int]$PrivateMode.IsPresent)){break}
 }
 if((Get-RelayDeskProcess).ProcessId -ne $child.Id -or $listeners.LocalPort -notcontains 49321 -or ($PrivateMode -and $listeners.LocalPort -notcontains 49322)){throw 'Listener ownership check failed.'}
 $res=Invoke-WebRequest -UseBasicParsing -Uri ($uri+'/') -TimeoutSec 5
 if($res.StatusCode -ne 200 -or !$res.Content.Contains('RelayDesk')){throw 'Dashboard failed its startup check.'}
 }catch{if(!$child.HasExited){$child.Kill();$null=$child.WaitForExit(5000)};throw}
 }elseif($PrivateMode){throw 'A server is already running.'}
 $errFile=Join-Path $root 'startup-error.txt'
 if(Test-Path $errFile){Remove-Item -LiteralPath $errFile}
}
function Enable-RelayDeskPrivate {
 if(Test-Path $pending){throw 'Finish cleanup with Off first.'}
 if(!(Test-Path $ts)){throw 'Install and sign in to Tailscale first.'}
 $identity=Get-RelayDeskIdentity
 if(Test-RouteBusy (Get-RelayDeskServe)){throw 'Tailscale port 8443 is occupied. No changes made.'}
 Write-Host "Allow $($identity.login) on https://$($identity.host) for this session only."
 Write-Host 'The certificate records the DNS name publicly. Keep this window open. Closing it ends the private session.'
 if((Read-Host 'Type YES to start private HTTPS') -cne 'YES'){return}
 Stop-VerifiedServer
 $proxy=$null
 try{
 [IO.File]::WriteAllText($routeFile,($identity | ConvertTo-Json -Compress),$utf8)
 Start-RelayDeskServer -PrivateMode
 $server=Get-RelayDeskProcess
 # Foreground Serve is temporary. Never configure a background route.
 [IO.File]::WriteAllText($lease,([string]$PID+':'+$server.ProcessId),$utf8)
 $arguments='"'+(Join-Path $root 'route-guard.cjs')+'" '+$PID+' '+$server.ProcessId
 $proxy=Start-Process -FilePath $node -ArgumentList $arguments -WindowStyle Hidden -PassThru
 for($i=0;$i -lt 20;$i++){
 Start-Sleep -Milliseconds 500
 if($proxy.HasExited){throw 'Serve stopped. Check HTTPS approval.'}
 if(Test-OurServe (Get-RelayDeskServe) $identity.host){break}
 }
 if($proxy.HasExited -or !(Test-OurServe (Get-RelayDeskServe) $identity.host) -or (Get-RelayDeskProcess).ProcessId -ne $server.ProcessId){throw 'Private endpoint verification failed.'}
 [IO.File]::WriteAllText($ready,'verified',$utf8)
 Write-Host "Verified https://$($identity.host) . Press Enter to end the session."
 while(!$proxy.HasExited -and (Test-Path $ready)){
 if([Console]::KeyAvailable -and [Console]::ReadKey($true).Key -eq 'Enter'){break}
 if((Get-RelayDeskProcess).ProcessId -ne $server.ProcessId -or !(Test-OurServe (Get-RelayDeskServe) $identity.host)){throw 'Private route changed.'}
 [IO.File]::SetLastWriteTimeUtc($lease,[DateTime]::UtcNow)
 Start-Sleep -Seconds 2
 }
 }finally{
 if(Test-Path $ready){Remove-Item -LiteralPath $ready -Force}
 if(Test-Path $lease){Remove-Item -LiteralPath $lease -Force}
 if($proxy -and !$proxy.HasExited){$null=$proxy.WaitForExit(4000);Start-Sleep -Milliseconds 400}
 Disable-RelayDeskPrivate
 }
}

function New-RelayDeskLogin {
 if((Test-Path $loginFile) -or (Test-Path $secretFile)){throw 'A login already exists. Use Rotate.'}
 $rng=[Security.Cryptography.RandomNumberGenerator]::Create()
 $bytes=[byte[]]::new(24)
 try{$rng.GetBytes($bytes)}finally{$rng.Dispose()}
 $secret=[Convert]::ToBase64String($bytes).Replace('+','-').Replace('/','_')
 $blob=[Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::ASCII.GetBytes($secret),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
 $proc=[Diagnostics.ProcessStartInfo]::new()
 $proc.FileName=$node
 $proc.Arguments='"'+(Join-Path $root 'server.cjs')+'" enroll'
 $proc.UseShellExecute=$false
 $proc.RedirectStandardInput=$true
 if($proc.PSObject.Properties.Name -contains 'StandardInputEncoding'){$proc.StandardInputEncoding=$utf8}
 $proc.CreateNoWindow=$true
 $child=[Diagnostics.Process]::Start($proc)
 $child.StandardInput.Write($secret)
 $child.StandardInput.Close()
 $child.WaitForExit()
 if($child.ExitCode -ne 0){throw 'Could not create a dashboard login.'}
 [IO.File]::WriteAllBytes($secretFile,$blob)
}
function Show-RelayDeskLogin {
 Add-Type -AssemblyName System.Windows.Forms
 $data=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($secretFile),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
 $window=New-Object Windows.Forms.Form
 $window.Text='RelayDesk | Private password'
 $window.Width=540;$window.Height=210;$window.StartPosition='CenterScreen'
 $label=New-Object Windows.Forms.Label
 $label.SetBounds(20,16,475,48)
 $label.Text="Use this dashboard password only on the address shown in the RelayDesk menu. Save it in your password manager. This window closes in 60 seconds."
 $field=New-Object Windows.Forms.TextBox
 $field.SetBounds(20,70,475,40);$field.Font=New-Object Drawing.Font('Consolas',15)
 $field.ReadOnly=$true;$field.Text=[Text.Encoding]::ASCII.GetString($data)
 $close=New-Object Windows.Forms.Button
 $close.Text='Close';$close.SetBounds(385,116,110,30);$close.Add_Click({$window.Close()})
 $window.Controls.AddRange(@($label,$field,$close));$window.CancelButton=$close
 $timer=New-Object Windows.Forms.Timer;$timer.Interval=60000;$timer.Add_Tick({$window.Close()})
 $timer.Start()
 try{[void]$window.ShowDialog()}finally{$timer.Stop();$timer.Dispose();$field.Clear();$window.Dispose()}
}
function Set-RelayDeskStartup {
 $link=(New-Object -ComObject WScript.Shell).CreateShortcut($startup)
 $link.TargetPath="$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
 $link.Arguments='-NoProfile -ExecutionPolicy RemoteSigned -WindowStyle Hidden -File "'+$PSCommandPath+'" -Action Start'
 $link.WorkingDirectory=$root;$link.Save()
}
# The list can only be changed here. The dashboard has no way to add a project.
function Get-RelayDeskProjects {
 $saved=[IO.File]::ReadAllText($projectFile)|ConvertFrom-Json
 if($saved.projects){return @($saved.projects)}
 if($saved.path){return @([pscustomobject]@{name=(Split-Path -Leaf $saved.path);path=$saved.path})}
}
function Save-RelayDeskProjects($Items){
 $rows=@($Items|ForEach-Object {@{name=[string]$_.name;path=[string]$_.path}})
 $temp=$projectFile+'.new'
 [IO.File]::WriteAllText($temp,(@{projects=$rows}|ConvertTo-Json -Compress -Depth 4),$utf8)
 Move-Item -LiteralPath $temp -Destination $projectFile -Force
}
function Add-RelayDeskProject([string]$Folder,[string]$Name){
 $Folder=$Folder.Trim().Trim('"')
 if(![IO.Path]::IsPathRooted($Folder) -or !(Test-Path -LiteralPath $Folder -PathType Container)){throw 'Enter the full path of an existing folder.'}
 $full=(Resolve-Path -LiteralPath $Folder).ProviderPath
 if($full -eq [IO.Path]::GetPathRoot($full)){throw 'Choose a project folder, not a whole drive.'}
 $full=$full.TrimEnd('\')
 $items=@(Get-RelayDeskProjects)
 if(@($items|Where-Object {$_.path.TrimEnd('\') -eq $full}).Count){throw 'That project is already listed.'}
 if($items.Count -ge 12){throw 'Remove a project first. The limit is 12.'}
 if(!$Name.Trim()){$Name=Split-Path -Leaf $full}
 $Name=$Name.Trim()
 if($Name.Length -gt 48){$Name=$Name.Substring(0,48)}
 if(@($items|Where-Object {$_.name -eq $Name}).Count){throw 'Another project has that name.'}
 Save-RelayDeskProjects ($items+[pscustomobject]@{name=$Name;path=$full})
}
function Remove-RelayDeskProject([int]$Number){
 $items=@(Get-RelayDeskProjects)
 if($Number -lt 1 -or $Number -gt $items.Count){throw 'Choose a number from the list.'}
 if($items.Count -eq 1){throw 'At least one project is needed.'}
 $drop=$items[$Number-1]
 Save-RelayDeskProjects @($items|Where-Object {$_ -ne $drop})
}
function Edit-RelayDeskProjects {
 while($true){
 Write-Host ''
 Write-Host 'Projects shown in RelayDesk, including on your phone when private access is on:'
 $n=0
 foreach($p in @(Get-RelayDeskProjects)){$n++;Write-Host "$n   $($p.name)   $($p.path)"}
 $pick=Read-Host 'A to add, a number to remove, Enter to go back'
 if(!$pick){return}
 try{
 if($pick -eq 'A'){Add-RelayDeskProject (Read-Host 'Full folder path') (Read-Host 'Name to show, or Enter for the folder name')}
 elseif($pick -match '^\d{1,2}$'){Remove-RelayDeskProject ([int]$pick)}
 }catch{Write-Host $_.Exception.Message -ForegroundColor Yellow}
 }
}
function Invoke-RelayDeskAction([string]$Choice){
 switch($Choice){
 'Init' {Start-RelayDeskServer}
 'Start' {Start-RelayDeskServer}
 'Stop' {Disable-RelayDeskPrivate}
 'Private' {Enable-RelayDeskPrivate}
 'Off' {Disable-RelayDeskPrivate}
 'Show' {Show-RelayDeskLogin}
 'Rotate' {
 if((Read-Host 'This signs out every device. Type RESET to replace the password') -ceq 'RESET'){
 Disable-RelayDeskPrivate
 foreach($f in @($loginFile,$secretFile)){if(Test-Path -LiteralPath $f){Remove-Item -LiteralPath $f}}
 New-RelayDeskLogin;Start-RelayDeskServer;Show-RelayDeskLogin
 }}
 'Auto' {Set-RelayDeskStartup}
 'NoAuto' {if(Test-Path -LiteralPath $startup){Remove-Item -LiteralPath $startup}}
 }
}
if($MyInvocation.InvocationName -eq '.'){return}
if($Action -ne 'Menu'){try{Invoke-RelayDeskAction $Action}catch{[IO.File]::WriteAllText((Join-Path $root 'startup-error.txt'),[DateTime]::UtcNow.ToString('o')+' Operation failed. Open the RelayDesk menu and check local access.');throw};exit}
while($true){
 Write-Host ''
 Write-Host 'RelayDesk' -ForegroundColor Cyan
 if(Test-Path (Join-Path $root 'startup-error.txt')){Write-Warning 'A previous launch failed. Check local access and route cleanup.'}
 try{if(Get-RelayDeskProcess){Write-Host "Running on this PC   $uri"}else{Write-Host 'Dashboard stopped'}}catch{Write-Warning $_.Exception.Message}


 Write-Host '1   Show password             2   Open on this PC'
 Write-Host '3   Start private session     4   Stop and remove private access'
 Write-Host '5   Start at Windows sign-in  6   Remove automatic start'
 Write-Host '7   Replace password          8   Stop and revoke access'
 Write-Host '9   Open instructions         P   Choose projects'
 Write-Host 'Q   Exit menu'
 $choice=Read-Host 'Choose'
 if($choice -eq 'Q'){break}
 try{
 switch($choice){
 '1' {Show-RelayDeskLogin}
 '2' {Start-RelayDeskServer;Start-Process $uri}
 '3' {Enable-RelayDeskPrivate}
 '4' {Disable-RelayDeskPrivate}
 '5' {Set-RelayDeskStartup}
 '6' {Invoke-RelayDeskAction 'NoAuto'}
 '7' {Invoke-RelayDeskAction 'Rotate'}
 '8' {Disable-RelayDeskPrivate}
 'P' {Edit-RelayDeskProjects}
 '9' {Start-Process notepad.exe -ArgumentList ('"'+(Join-Path $root 'README.md')+'"')}
 }
 }catch{Write-Host $_.Exception.Message -ForegroundColor Yellow}
}
