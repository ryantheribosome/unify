param([switch]$InstallShortcut,[switch]$Preview)
$ErrorActionPreference='Stop'
$base=Join-Path $env:LOCALAPPDATA 'Unify'
$target=Join-Path $base 'app'
$null=New-Item -ItemType Directory -Path $target -Force
$sdk=Join-Path $PSScriptRoot '.local/webview'
if(!(Test-Path -LiteralPath "$sdk/lib/net462/Microsoft.Web.WebView2.WinForms.dll")){
    $zip=Join-Path $PSScriptRoot '.local/webview.zip'
    Invoke-WebRequest -Uri 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.4402.50/microsoft.web.webview2.1.0.4402.50.nupkg' -OutFile $zip
    if((Get-FileHash $zip).Hash -ne 'CE932A5FC2E49A050839434EEC3D31F8FF0B7CB8E2FFCC79CB541B256F4B1F2B'){throw 'Unexpected WebView2 SDK package'}
    Expand-Archive -LiteralPath $zip -DestinationPath $sdk
}
if(!$Preview){Copy-Item "$sdk/lib/net462/Microsoft.Web.WebView2.Core.dll","$sdk/lib/net462/Microsoft.Web.WebView2.WinForms.dll","$sdk/runtimes/win-x64/native/WebView2Loader.dll" -Destination $target}
$node=(Get-Command node.exe).Source
$runtime=Join-Path $target 'runtime'
if(!(Test-Path -LiteralPath "$runtime\node.exe")){throw 'Run node Stage-Unify.cjs before building the desktop app.'}
$paths=@("$runtime\node.exe",$runtime,$runtime,"$env:LOCALAPPDATA\CodexToolkit\git\cmd")
foreach($tool in 'claude.exe','codex.exe','git.exe'){
    $found=Get-Command $tool -ErrorAction SilentlyContinue
    if($found){$paths+=Split-Path $found.Source}
}
if(!$Preview){[IO.File]::WriteAllLines("$target\paths.txt",[string[]]$paths)}
$exe=Join-Path $target $(if($Preview){'UnifyPreview.exe'}else{'Unify.exe'})
& "$env:SystemRoot\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe "/resource:$PSScriptRoot\UnifyCaption.js,caption.js" "/resource:$PSScriptRoot\folder-links.js,folder-links.js" "/resource:$PSScriptRoot\UnifySyncDialog.js,sync.js" /platform:x64 /optimize+ "/win32icon:$base\Unify.ico" "/out:$exe" /reference:System.Windows.Forms.dll /reference:System.Drawing.dll "/reference:$target\Microsoft.Web.WebView2.Core.dll" "/reference:$target\Microsoft.Web.WebView2.WinForms.dll" "$PSScriptRoot\UnifyDesktop.cs"
if($LASTEXITCODE){throw 'Unify desktop compilation failed'}
if($InstallShortcut){
    $shell=New-Object -ComObject WScript.Shell
    foreach($location in 'Desktop','Programs'){
        $link=$shell.CreateShortcut((Join-Path ([Environment]::GetFolderPath($location)) 'Unify.lnk'))
        $link.TargetPath=$exe
        $link.Arguments=''
        $link.WorkingDirectory=$target
        $link.IconLocation="$exe,0"
        $link.Description='Unify desktop workspace'
        $link.Save()
    }
}
