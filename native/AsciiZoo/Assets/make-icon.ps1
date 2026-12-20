# Draws the app icon (AsciiZoo.ico) from scratch: an ASCII fish, "><>", swimming on a dark tile,
# at 16-256 px. Run it from anywhere with Windows PowerShell or pwsh:
#   powershell -ExecutionPolicy Bypass -File native/AsciiZoo/Assets/make-icon.ps1
Add-Type -AssemblyName System.Drawing

$sizes = 16, 20, 24, 32, 40, 48, 64, 128, 256
$out = Join-Path $PSScriptRoot "AsciiZoo.ico"

function New-RoundedRect([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = 2 * $r
  $p.AddArc($x, $y, $d, $d, 180, 90)
  $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $p.CloseFigure()
  return $p
}

function Draw-Icon([int]$s) {
  $bmp = New-Object System.Drawing.Bitmap $s, $s, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = "AntiAlias"
  $g.TextRenderingHint = "AntiAliasGridFit"
  $g.Clear([System.Drawing.Color]::Transparent)

  # The tile: deep night blue, a little lighter at the top.
  $m = [Math]::Max(1, [Math]::Round($s / 32))
  $tile = New-RoundedRect $m $m ($s - 2 * $m) ($s - 2 * $m) ([Math]::Max(2, $s * 0.22))
  $bg = New-Object System.Drawing.Drawing2D.LinearGradientBrush (New-Object System.Drawing.Point 0, 0), (New-Object System.Drawing.Point 0, $s), ([System.Drawing.Color]::FromArgb(255, 30, 36, 52)), ([System.Drawing.Color]::FromArgb(255, 10, 12, 20))
  $g.FillPath($bg, $tile)
  if ($s -ge 32) {
    $rim = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(70, 139, 211, 176)), ([Math]::Max(1, $s / 64))
    $g.DrawPath($rim, $tile)
  }

  # The fish, in mint, as big as the tile allows.
  $mint = [System.Drawing.Color]::FromArgb(255, 139, 211, 176)
  # Drawn a glyph at a time, closer than monospace spacing, so the three read as one fish.
  $fmt = [System.Drawing.StringFormat]::GenericTypographic
  $font = New-Object System.Drawing.Font "Consolas", ($s * 0.5), ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
  $cell = $g.MeasureString(">", $font, 1000, $fmt)
  $step = $cell.Width * 0.62
  $width = 2 * $step + $cell.Width
  $x = ($s - $width) / 2
  $y = ($s - $cell.Height) / 2 + $s * 0.05
  $ink = New-Object System.Drawing.SolidBrush $mint
  $i = 0
  foreach ($ch in [char[]]"><>") { $g.DrawString([string]$ch, $font, $ink, $x + $i * $step, $y, $fmt); $i++ }

  # Bubbles above it, where there's room.
  if ($s -ge 40) {
    $bub = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(200, 240, 200, 120))
    $small = New-Object System.Drawing.Font "Consolas", ($s * 0.16), ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
    $g.DrawString("o", $small, $bub, $s * 0.70, $s * 0.12, $fmt)
    $g.DrawString(".", $small, $bub, $s * 0.60, $s * 0.22, $fmt)
  }
  $g.Dispose()
  return $bmp
}

# An .ico of PNG images (Vista and later read these at every size).
$pngs = foreach ($s in $sizes) {
  $bmp = Draw-Icon $s
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  , $ms.ToArray()
}
$fs = [System.IO.File]::Create($out)
$w = New-Object System.IO.BinaryWriter $fs
$w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $s = $sizes[$i]
  $b = if ($s -ge 256) { 0 } else { $s }
  $w.Write([byte]$b); $w.Write([byte]$b); $w.Write([byte]0); $w.Write([byte]0)
  $w.Write([uint16]1); $w.Write([uint16]32)
  $w.Write([uint32]$pngs[$i].Length); $w.Write([uint32]$offset)
  $offset += $pngs[$i].Length
}
foreach ($p in $pngs) { $w.Write($p) }
$w.Close()
Write-Output "Wrote $out ($((Get-Item $out).Length) bytes)"
