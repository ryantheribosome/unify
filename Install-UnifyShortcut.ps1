$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
$base=Join-Path $env:LOCALAPPDATA 'Unify'
$icon=Join-Path $base 'Unify.ico'
$bitmap=[Drawing.Bitmap]::new(64,64)
$g=[Drawing.Graphics]::FromImage($bitmap)
$g.SmoothingMode='AntiAlias'
$brush=[Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml('#0f766e'))
foreach($x in 0,34){foreach($y in 0,34){$g.FillEllipse($brush,$x,$y,30,30)}}
$g.FillRectangle($brush,15,0,34,64)
$g.FillRectangle($brush,0,15,64,34)
$pen=[Drawing.Pen]::new([Drawing.Color]::White,8)
$pen.StartCap='Round'
$pen.EndCap='Round'
$g.DrawLine($pen,20,17,20,32)
$g.DrawLine($pen,44,17,44,32)
$g.DrawArc($pen,20,20,24,24,0,180)
$ico=[Drawing.Icon]::FromHandle($bitmap.GetHicon())
$out=[IO.File]::Create($icon)
try{$ico.Save($out)}finally{$out.Dispose();$ico.Dispose();$g.Dispose();$pen.Dispose();$brush.Dispose();$bitmap.Dispose()}
& node (Join-Path $PSScriptRoot 'Stage-Unify.cjs')
if($LASTEXITCODE){throw 'Unify runtime staging failed'}
& (Join-Path $PSScriptRoot 'Build-UnifyDesktop.ps1') -InstallShortcut
