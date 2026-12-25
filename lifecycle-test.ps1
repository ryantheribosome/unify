# Synthetic, private, temporary installation. No Tailscale, account or workspace access.
$ErrorActionPreference='Stop'
$testRoot=Join-Path ([IO.Path]::GetTempPath()) ('relaydesk-test-'+[guid]::NewGuid().ToString('N'))
$null=New-Item -ItemType Directory -Path $testRoot
$me=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
& icacls.exe $testRoot /inheritance:r /grant:r ("*"+$me+":(OI)(CI)F") '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
if($LASTEXITCODE -ne 0){throw 'Private test folder unavailable.'}
function Assert-Test($ok,[string]$why){if(!$ok){throw $why}}
function Get-TestPort {
 $socket=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
 $socket.Start()
 try{return $socket.LocalEndpoint.Port}finally{$socket.Stop()}
}
$portA=Get-TestPort
$portB=Get-TestPort
if($portA -eq $portB){throw 'Test port collision.'}
foreach($f in 'RelayDesk.ps1','server.cjs','index.html','style.css','app.js'){
 $body=[IO.File]::ReadAllText((Join-Path $PSScriptRoot $f)).Replace('49321',[string]$portA).Replace('49322',[string]$portB)
 [IO.File]::WriteAllText((Join-Path $testRoot $f),$body,[Text.UTF8Encoding]::new($false))
}
[IO.File]::WriteAllText((Join-Path $testRoot 'workspace.json'),'{}')
[IO.File]::WriteAllText((Join-Path $testRoot 'collector.cjs'),'module.exports={collect:async()=>({snapshot:{at:Date.now(),chats:[],agents:[],usage:[],warnings:[],limits:[]}}),messages:async()=>null}')
. (Join-Path $testRoot 'RelayDesk.ps1')
$ts=Join-Path $testRoot 'absent.exe'
function Read-Host {return 'RESET'}
function Show-RelayDeskLogin {}
function Get-TestLogin {
 $bytes=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($secretFile),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
 return [Text.Encoding]::ASCII.GetString($bytes)
}
function Test-HttpCode($Request,[int]$Expected){
 $code=0
 try{$res=Invoke-WebRequest @Request -UseBasicParsing;$code=[int]$res.StatusCode}catch{if($_.Exception.Response){$code=[int]$_.Exception.Response.StatusCode}else{throw}}
 Assert-Test ($code -eq $Expected) "Expected $Expected, received $code"
}
try{
 $sample='{"TCP":{"8443":{"HTTPS":true}},"Web":{"host.net.ts.net:8443":{"Handlers":{"/":{"Proxy":"URI"}}}}}'.Replace('URI',$privateUri) | ConvertFrom-Json
 Assert-Test (Test-OurServe $sample 'host.net.ts.net:8443') 'Exact route was not accepted'
 Assert-Test (Test-OurServe @{Foreground=@{a=$sample}|ConvertTo-Json -Depth 12|ConvertFrom-Json} 'host.net.ts.net:8443') 'Foreground status'
 $sample | Add-Member -NotePropertyName AllowFunnel -NotePropertyValue ([pscustomobject]@{'host.net.ts.net:8443'=$true})
 Assert-Test (!(Test-OurServe $sample 'host.net.ts.net:8443')) 'Funnel must be rejected'
 $one=(New-Item -ItemType Directory -Path (Join-Path $testRoot 'one')).FullName
 $two=(New-Item -ItemType Directory -Path (Join-Path $testRoot 'two')).FullName
 [IO.File]::WriteAllText($projectFile,(@{path=$one}|ConvertTo-Json -Compress))
 Assert-Test ((Get-RelayDeskProjects).name -eq 'one') 'Earlier project format was not read'
 Add-RelayDeskProject ('"'+$two+'\"') ''
 $saved=[IO.File]::ReadAllText($projectFile)|ConvertFrom-Json
 Assert-Test ($saved.projects.Count -eq 2 -and $saved.projects[1].path -eq $two -and $saved.projects[1].name -eq 'two') 'Project was not saved'
 foreach($bad in 'one','C:\',$two,(Join-Path $testRoot 'absent')){
 $failed=$false
 try{Add-RelayDeskProject $bad 'other'}catch{$failed=$true}
 Assert-Test $failed "Unsuitable project was accepted: $bad"
 }
 Remove-RelayDeskProject 1
 $failed=$false
 try{Remove-RelayDeskProject 1}catch{$failed=$true}
 $saved=[IO.File]::ReadAllText($projectFile)|ConvertFrom-Json
 Assert-Test ($failed -and @($saved.projects).Count -eq 1 -and $saved.projects[0].path -eq $two) 'Project removal is wrong'
 Start-RelayDeskServer
 $old=Get-TestLogin
 $headers=@{'X-RelayDesk'='1';Origin=$uri}
 $payload=@{password=$old}|ConvertTo-Json -Compress
 $auth=Invoke-RestMethod -UseBasicParsing -Method Post -Uri ($uri+'/login') -Headers $headers -ContentType 'application/json' -Body $payload -SessionVariable session
 Assert-Test ([bool]$auth.proof) 'Missing browser proof'
 $headers['X-RelayDesk-Proof']=$auth.proof
 $statusRequest=@{Uri=$uri+'/status';Headers=$headers;WebSession=$session}
 Test-HttpCode $statusRequest 200
 [IO.File]::WriteAllText($pidFile,'corrupt')
 Invoke-RelayDeskAction Rotate
 Assert-Test ($old -cne (Get-TestLogin)) 'Rotation did not change password'
 Test-HttpCode $statusRequest 401
 Test-HttpCode @{Uri=$uri+'/login';Method='Post';Body=$payload;ContentType='application/json';Headers=@{'X-RelayDesk'='1';Origin=$uri}} 401
 Remove-Item -LiteralPath $pidFile
 Invoke-RelayDeskAction Off
 Assert-Test (@(Get-RelayDeskListeners).Count -eq 0) 'Off with no PID or route failed'
 Start-RelayDeskServer
 [IO.File]::WriteAllText($pidFile,[string]$PID)
 [IO.File]::WriteAllText($routeFile,'{}')
 [IO.File]::WriteAllText($ready,'test')
 $failed=$false
 try{Disable-RelayDeskPrivate}catch{$failed=$true}
 Assert-Test ($failed -and (Test-Path $pending) -and !(Test-Path $ready) -and !(Test-Path $routeFile)) 'Failed cleanup did not revoke configuration'
 Assert-Test (@(Get-RelayDeskListeners).Count -eq 0) 'Server was left running'
 $failed=$false
 try{Start-RelayDeskServer}catch{$failed=$true}
 Assert-Test $failed 'Pending cleanup must block restart'
 $probe=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,$portA)
 $probe.Start()
 try{
 $failed=$false
 try{Stop-VerifiedServer}catch{$failed=$true}
 Assert-Test $failed 'Failed to flag foreign listener'
 Assert-Test $probe.Server.IsBound 'Foreign process was affected'
 }finally{$probe.Stop()}
 Write-Output 'Passed: project list, route identity, public rejection, rotation and real session revocation, corrupt/stale/missing PID, missing route, interrupted cleanup, startup refusal and foreign listener.'
}finally{
 if($root -eq $testRoot){
 Stop-VerifiedServer
 $resolved=(Resolve-Path -LiteralPath $testRoot).ProviderPath
 if([IO.Path]::GetDirectoryName($resolved) -eq [IO.Path]::GetTempPath().TrimEnd('\') -and [IO.Path]::GetFileName($resolved) -match '^relaydesk-test-[a-f0-9]{32}$'){Remove-Item -LiteralPath $resolved -Recurse -Force}
 }
}
