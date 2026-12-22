param([ValidateSet('Menu','Init','Start','Stop','Private','Off','Show','Rotate','Auto','NoAuto')][string]$Action='Menu')
$ErrorActionPreference='Stop'
$root=$PSScriptRoot
$node="$env:LOCALAPPDATA\CodexToolkit\node\node.exe"
$ts="$env:ProgramFiles\Tailscale\tailscale.exe"
$uri='http://127.0.0.1:49321'
$loginFile=Join-Path $root 'login.json'
$secretFile=Join-Path $root 'login.dpapi'
$routeFile=Join-Path $root 'private.json'
$pidFile=Join-Path $root 'server.pid'
$startup=Join-Path ([Environment]::GetFolderPath('Startup')) 'RelayDesk.lnk'
$utf8=[Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Security
function Get-RelayDeskProcess {
 if(!(Test-Path -LiteralPath $pidFile)){return}
 $idValue=[int][IO.File]::ReadAllText($pidFile)
 $proc=Get-CimInstance Win32_Process -Filter "ProcessId=$idValue" -ErrorAction SilentlyContinue
 if($proc -and $proc.ExecutablePath -eq $node -and $proc.CommandLine.Contains((Join-Path $root 'server.cjs'))){return $proc}
}
function Stop-RelayDeskServer {
 $proc=Get-RelayDeskProcess
 if($proc){Stop-Process -Id $proc.ProcessId -ErrorAction Stop; Start-Sleep -Milliseconds 300}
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
function Start-RelayDeskServer {
 if(!(Test-Path $loginFile)){New-RelayDeskLogin}
 if(!(Get-RelayDeskProcess)){
 $child=Start-Process -FilePath $node -ArgumentList ('"'+(Join-Path $root 'server.cjs')+'"') -WorkingDirectory $root -WindowStyle Hidden -PassThru
 Start-Sleep -Milliseconds 1000
 if($child.HasExited -or (Get-RelayDeskProcess).ProcessId -ne $child.Id){throw 'RelayDesk did not start. Check whether another program is using port 49321.'}
 }
 $res=Invoke-WebRequest -UseBasicParsing -Uri ($uri+'/') -TimeoutSec 5
 if($res.StatusCode -ne 200 -or !$res.Content.Contains('RelayDesk')){throw 'Dashboard unavailable.'}
}
function Get-RelayDeskRoute {
 if(Test-Path $routeFile){return ([IO.File]::ReadAllText($routeFile)|ConvertFrom-Json)}
}
function Get-RelayDeskServe {
 $config=& $ts serve status --json
 if($LASTEXITCODE -ne 0){throw 'Could not check Tailscale Serve.'}
 if(!$config){return}
 return ($config|ConvertFrom-Json)
}
function Test-OurServe($serve,$endpoint) {
 if(!$endpoint){return $false}
 $instance=$serve.Web.$endpoint
 return ($instance.Handlers.'/'.Proxy -eq $uri -and !$serve.AllowFunnel.$endpoint -and @($instance.Handlers.PSObject.Properties).Count -eq 1)
}
function Enable-RelayDeskPrivate {
 if(!(Test-Path $ts)){
 if(Get-Process winget -ErrorAction SilentlyContinue){throw 'An installer is already running. Finish the Windows approval prompt, then retry.'}
 & winget.exe install --id Tailscale.Tailscale --exact --source winget
 if(!(Test-Path $ts)){throw 'Install Tailscale on this computer and retry.'}
 }
 $state=& $ts status --json | ConvertFrom-Json
 if($state.BackendState -ne 'Running'){
 Write-Host 'Sign in to Tailscale in the browser, then return here.'
 & $ts login
 if($LASTEXITCODE -ne 0){throw 'Tailscale sign-in is incomplete.'}
 $state=& $ts status --json | ConvertFrom-Json
 }
 $dns=([string]$state.Self.DNSName).TrimEnd('.').ToLowerInvariant()
 $uid=[string]$state.Self.UserID
 $login=[string]$state.User.$uid.LoginName
 if($state.BackendState -ne 'Running' -or $dns -notmatch '^[a-z0-9-]+(\.[a-z0-9-]+)+\.ts\.net$' -or !$login.Trim() -or $state.Self.Tags.Count -gt 0){throw 'A signed-in personal Tailscale device with MagicDNS is required.'}
 $endpoint=$dns+':8443'
 $prev=Get-RelayDeskRoute
 $serve=Get-RelayDeskServe
 if($prev -and ($prev.host -ne $endpoint -or $prev.login -ne $login)){throw 'The Tailscale account or device changed. Turn off the previous route first.'}
 $ours=$prev -and (Test-OurServe $serve $endpoint)
 if(!$ours -and ($serve.TCP.'8443' -or $serve.Web.$endpoint -or $serve.AllowFunnel.$endpoint)){throw 'Tailscale port 8443 is already configured. Existing service left untouched.'}
 if(!$ours){
 Write-Host "Private address   https://$endpoint"
 Write-Host "Allowed account   $login"
 Write-Host 'HTTPS certificates put the computer and tailnet DNS name in a public certificate log. The dashboard stays private.'
 if((Read-Host 'Type YES to enable private HTTPS on this PC') -cne 'YES'){return}
 Stop-RelayDeskServer
 [IO.File]::WriteAllText($routeFile,(@{host=$endpoint;login=$login}|ConvertTo-Json -Compress),$utf8)
 Start-RelayDeskServer
 & $ts serve --bg --https=8443 $uri
 if($LASTEXITCODE -ne 0){Stop-RelayDeskServer;throw 'Serve could not start. Enable HTTPS in Tailscale if prompted, then retry.'}
 }else{Start-RelayDeskServer}
 $verify=Get-RelayDeskServe
 if(!(Test-OurServe $verify $endpoint)){Stop-RelayDeskServer;throw 'Private route could not be verified. RelayDesk stopped. Check tailscale serve status.'}
 Write-Host "Private route configured. Test https://$endpoint from your signed-in phone."
 Write-Host 'For replies, use T3 Code > Settings > Sharing & access > Tailscale HTTPS, and pair your own browser with T3.'
}
function Disable-RelayDeskPrivate {
 $prev=Get-RelayDeskRoute
 if(!$prev){return}
 Stop-RelayDeskServer
 if(!(Test-Path $ts)){throw 'Server stopped. Check Tailscale Serve configuration before restarting.'}
 $serve=Get-RelayDeskServe
 if(Test-OurServe $serve $prev.host){
 & $ts serve --bg --https=8443 $uri off
 if($LASTEXITCODE -ne 0){throw 'Server stopped. Could not turn off Serve.'}
 }elseif($serve.TCP.'8443'){throw 'Server stopped. Route changed externally and was left untouched.'}
 Remove-Item -LiteralPath $routeFile
}
function Set-RelayDeskStartup {
 $link=(New-Object -ComObject WScript.Shell).CreateShortcut($startup)
 $link.TargetPath="$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
 $link.Arguments='-NoProfile -ExecutionPolicy RemoteSigned -WindowStyle Hidden -File "'+$PSCommandPath+'" -Action Start'
 $link.WorkingDirectory=$root;$link.Save()
}
function Invoke-RelayDeskAction([string]$Choice){
 switch($Choice){
 'Init' {Start-RelayDeskServer}
 'Start' {Start-RelayDeskServer}
 'Stop' {Stop-RelayDeskServer}
 'Private' {Enable-RelayDeskPrivate}
 'Off' {Disable-RelayDeskPrivate}
 'Show' {Show-RelayDeskLogin}
 'Rotate' {
 if((Read-Host 'This signs out every device. Type RESET to replace the password') -ceq 'RESET'){
 Stop-RelayDeskServer
 foreach($f in @($loginFile,$secretFile)){if(Test-Path -LiteralPath $f){Remove-Item -LiteralPath $f}}
 New-RelayDeskLogin;Start-RelayDeskServer;Show-RelayDeskLogin
 }}
 'Auto' {Set-RelayDeskStartup}
 'NoAuto' {if(Test-Path -LiteralPath $startup){Remove-Item -LiteralPath $startup}}
 }
}
if($Action -ne 'Menu'){Invoke-RelayDeskAction $Action;exit}
while($true){
 Write-Host ''
 Write-Host 'RelayDesk' -ForegroundColor Cyan
 if(Get-RelayDeskProcess){Write-Host "Running on this PC   $uri"}else{Write-Host 'Dashboard stopped'}
 $current=Get-RelayDeskRoute
 if($current){Write-Host ('Configured address   https://'+$current.host)}
 Write-Host '1   Show password             2   Open on this PC'
 Write-Host '3   Set up private access     4   Stop and remove private access'
 Write-Host '5   Start at Windows sign-in  6   Remove automatic start'
 Write-Host '7   Replace password          8   Stop server now'
 Write-Host '9   Open instructions         Q   Exit menu'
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
 '8' {Stop-RelayDeskServer}
 '9' {Start-Process notepad.exe -ArgumentList ('"'+(Join-Path $root 'README.md')+'"')}
 }
 }catch{Write-Host $_.Exception.Message -ForegroundColor Yellow}
}
