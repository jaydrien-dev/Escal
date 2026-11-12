# Builds the invented picture documents of the vision test set and the exact answers for each, from the same data. Windows PowerShell 5.1 (System.Drawing).
#   powershell -ExecutionPolicy Bypass -File fixtures/labelled/vision/make.ps1
# Everything here is invented: no real supplier, price or document. The script is plain ASCII on purpose (other text is built from code points).
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$here = $PSScriptRoot
$rand = New-Object System.Random 20261113
function U([string]$s) { [regex]::Unescape($s) }
function Color($hex) { [System.Drawing.ColorTranslator]::FromHtml($hex) }

# One page: header lines, a table (columns: title, key, x), rows, footer lines. Style: size, colours, tilt, speckle, blur, low resolution, format.
function Render($d) {
  $w = $d.W; $h = $d.H
  $bmp = New-Object System.Drawing.Bitmap $w, $h
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'; $g.TextRenderingHint = 'AntiAlias'
  $g.Clear((Color $d.Bg))
  $brush = New-Object System.Drawing.SolidBrush (Color $d.Fg)
  $font = New-Object System.Drawing.Font $d.Font, $d.Size
  $bold = New-Object System.Drawing.Font $d.Font, $d.Size, ([System.Drawing.FontStyle]::Bold)
  $y = 20
  foreach ($line in $d.Head) { $g.DrawString($line, $bold, $brush, 30, $y); $y += $d.Size * 2.1 }
  $y += 10
  foreach ($c in $d.Cols) { $g.DrawString($c.Title, $bold, $brush, $c.X, $y) }
  $y += $d.Size * 1.6
  $pen = New-Object System.Drawing.Pen (Color $d.Fg), 1
  $g.DrawLine($pen, 24, $y - 4, $w - 24, $y - 4)
  foreach ($r in $d.Rows) {
    foreach ($c in $d.Cols) { $g.DrawString([string]$r[$c.Key], $font, $brush, $c.X, $y) }
    if ($r.Strike) { $sx = ($d.Cols | Where-Object { $_.Key -eq $r.Strike }).X; $g.DrawLine($pen, $sx, $y + $d.Size * 0.75, $sx + $d.Size * 3.4, $y + $d.Size * 0.75) }
    $y += $d.Size * 2.0
  }
  $y += 10
  foreach ($line in $d.Foot) { $g.DrawString($line, $font, $brush, 30, $y); $y += $d.Size * 1.6 }
  $g.Dispose()
  $out = $bmp
  if ($d.Speckle) { for ($i = 0; $i -lt $d.Speckle; $i++) { $out.SetPixel($rand.Next($w), $rand.Next($h), (Color '#888888')) } }
  if ($d.Blur) { # soften: shrink then enlarge
    $small = New-Object System.Drawing.Bitmap $out, ([int]($w * $d.Blur)), ([int]($h * $d.Blur))
    $big = New-Object System.Drawing.Bitmap $w, $h
    $gb = [System.Drawing.Graphics]::FromImage($big); $gb.InterpolationMode = 'HighQualityBilinear'; $gb.DrawImage($small, 0, 0, $w, $h); $gb.Dispose(); $out = $big
  }
  if ($d.Tilt) { # turn the page a little, on a plain background
    $rot = New-Object System.Drawing.Bitmap $w, $h
    $gr = [System.Drawing.Graphics]::FromImage($rot); $gr.Clear((Color '#d8d8d8')); $gr.InterpolationMode = 'HighQualityBicubic'
    $gr.TranslateTransform($w / 2, $h / 2); $gr.RotateTransform($d.Tilt); $gr.TranslateTransform(-$w / 2, -$h / 2)
    $gr.DrawImage($out, 0, 0, $w, $h); $gr.Dispose(); $out = $rot
  }
  return $out
}

function Save($bmp, $name, $jpegQuality) {
  $path = Join-Path $here $name
  if ($jpegQuality) {
    $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
    $p = New-Object System.Drawing.Imaging.EncoderParameters 1
    $p.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), ([int64]$jpegQuality)
    $bmp.Save($path, $codec, $p)
  } else { $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png) }
}

# The exact answer for a document: every price on it, with the fields that can be read. Locations are not scored.
function Answers($name, $supplier, $rows, $from, $to) {
  $list = @()
  foreach ($r in $rows) {
    $rec = [ordered]@{}
    if ($supplier) { $rec.counterparty = @{ value = $supplier; location = 'image' } }
    $rec.item = @{ value = $r.Item; location = 'image' }
    $rec.value = @{ value = [double]$r.Num; location = 'image' }
    $rec.currency = @{ value = $r.Cur; location = 'image' }
    if ($r.Unit) { $rec.unit = @{ value = $r.Unit; location = 'image' } }
    $f = if ($r.From) { $r.From } else { $from }; $t = if ($r.To) { $r.To } else { $to }
    if ($f) { $rec.valid_from = @{ value = $f; location = 'image' } }
    if ($t) { $rec.valid_to = @{ value = $t; location = 'image' } }
    $list += , $rec
  }
  $json = if ($list.Count -eq 0) { '[]' } else { ConvertTo-Json -InputObject $list -Depth 6 }
  [System.IO.File]::WriteAllText((Join-Path $here "$name.expected.json"), $json, (New-Object System.Text.UTF8Encoding $false))
}

$std = @(@{ Title = 'Item'; Key = 'Item'; X = 30 }, @{ Title = 'Price'; Key = 'Price'; X = 260 }, @{ Title = 'Cur'; Key = 'Cur'; X = 370 }, @{ Title = 'Unit'; Key = 'Unit'; X = 460 }, @{ Title = 'From'; Key = 'From'; X = 590 }, @{ Title = 'To'; Key = 'To'; X = 740 })
function Row($item, $num, $cur, $unit, $from, $to) { @{ Item = $item; Num = $num; Price = ('{0:N2}' -f $num); Cur = $cur; Unit = $unit; From = $from; To = $to } }

# 1. A clean table, four prices, every field on every row.
$r1 = @((Row 'WIDGET-A' 4.2 'USD' 'per unit' '2026-11-01' '2026-11-30'), (Row 'WIDGET-B' 12.75 'USD' 'per kg' '2026-11-01' '2026-11-30'), (Row 'GASKET-9' 0.85 'USD' 'per piece' '2026-11-01' '2026-12-31'), (Row 'BRACKET-L' 22 'USD' 'per set' '2026-11-15' '2026-12-15'))
Save (Render @{ W = 900; H = 420; Bg = '#ffffff'; Fg = '#111111'; Font = 'Arial'; Size = 17; Head = @('Supplier Delta Trading', 'Price list, November 2026'); Cols = $std; Rows = $r1; Foot = @() }) 'pricelist-clean.png'
Answers 'pricelist-clean.png' 'Supplier Delta Trading' $r1 $null $null

# 2. A tilted, speckled quotation with thousands separators and one validity range for the whole page.
$r2 = @((Row 'VALVE-12' 1250 'MYR' 'per unit' $null $null), (Row 'PUMP-3B' 8400.5 'MYR' 'per unit' $null $null), (Row 'SEAL-KIT' 96.9 'MYR' 'per kit' $null $null))
$c2 = @(@{ Title = 'Item'; Key = 'Item'; X = 30 }, @{ Title = 'Unit price'; Key = 'Price'; X = 280 }, @{ Title = 'Cur'; Key = 'Cur'; X = 440 }, @{ Title = 'Per'; Key = 'Unit'; X = 540 })
Save (Render @{ W = 820; H = 380; Bg = '#fbfbf6'; Fg = '#1a1a1a'; Font = 'Arial'; Size = 17; Head = @('Harbor Components Sdn Bhd', 'QUOTATION Q-2026-117'); Cols = $c2; Rows = $r2; Foot = @('Prices valid from 2026-11-10 until 2026-11-24'); Speckle = 1800; Tilt = 2.5 }) 'quotation-tilted.png'
Answers 'quotation-tilted.png' 'Harbor Components Sdn Bhd' $r2 '2026-11-10' '2026-11-24'

# 3. Small and low resolution, like a screenshot from a phone.
$r3 = @((Row 'CABLE-5M' 3.4 'USD' 'per roll' $null $null), (Row 'CABLE-10M' 6.1 'USD' 'per roll' $null $null), (Row 'PLUG-EU' 1.15 'USD' 'per piece' $null $null))
$c3 = @(@{ Title = 'Item'; Key = 'Item'; X = 16 }, @{ Title = 'Price'; Key = 'Price'; X = 170 }, @{ Title = 'Cur'; Key = 'Cur'; X = 245 }, @{ Title = 'Unit'; Key = 'Unit'; X = 300 })
Save (Render @{ W = 460; H = 240; Bg = '#ffffff'; Fg = '#222222'; Font = 'Arial'; Size = 11; Head = @('Supplier Foxtrot'); Cols = $c3; Rows = $r3; Foot = @('Valid until 2026-12-15'); Blur = 0.6 }) 'screenshot-small.png'
Answers 'screenshot-small.png' 'Supplier Foxtrot' $r3 $null '2026-12-15'

# 4. A poor photo: grey on grey, soft, slightly turned, saved as a JPEG.
$r4 = @((Row 'ROD-STEEL' 5.8 'GBP' 'per metre' $null $null), (Row 'ROD-ALU' 4.35 'GBP' 'per metre' $null $null), (Row 'ROD-BRASS' 9.9 'GBP' 'per metre' $null $null))
$c4 = @(@{ Title = 'Item'; Key = 'Item'; X = 30 }, @{ Title = 'Price'; Key = 'Price'; X = 250 }, @{ Title = 'Cur'; Key = 'Cur'; X = 360 }, @{ Title = 'Unit'; Key = 'Unit'; X = 450 })
Save (Render @{ W = 760; H = 360; Bg = '#c9c9c4'; Fg = '#4a4a46'; Font = 'Arial'; Size = 17; Head = @('Supplier Golf Metals'); Cols = $c4; Rows = $r4; Foot = @('Valid from 2026-11-03 to 2026-12-03'); Blur = 0.7; Tilt = -1.8; Speckle = 900 }) 'photo-lowcontrast.jpg' 55
Answers 'photo-lowcontrast.jpg' 'Supplier Golf Metals' $r4 '2026-11-03' '2026-12-03'

# 5. Chinese and Malay labels around the same kind of facts. The unit is copied as written.
$zhUnit = U '每个'
$r5 = @((Row 'WIDGET-E' 3.6 'USD' $zhUnit '2026-11-05' '2026-12-05'), (Row 'WIDGET-F' 5.6 'MYR' 'setiap unit' '2026-11-05' '2026-12-05'))
$c5 = @(@{ Title = (U '产品 / Item'); Key = 'Item'; X = 30 }, @{ Title = (U '单价 / Harga'); Key = 'Price'; X = 250 }, @{ Title = 'Cur'; Key = 'Cur'; X = 400 }, @{ Title = (U '单位 / Unit'); Key = 'Unit'; X = 480 }, @{ Title = (U '起 / Dari'); Key = 'From'; X = 640 }, @{ Title = (U '至 / Hingga'); Key = 'To'; X = 790 })
Save (Render @{ W = 960; H = 300; Bg = '#ffffff'; Fg = '#111111'; Font = 'Microsoft YaHei'; Size = 16; Head = @(('Supplier Echo  ' + (U '供应商') + ' / Pembekal')); Cols = $c5; Rows = $r5; Foot = @() }) 'mixed-language.png'
Answers 'mixed-language.png' 'Supplier Echo' $r5 $null $null

# 6. Decoys: an old price crossed out beside the new one. Only the current price counts.
$r6 = @((Row 'WIDGET-G' 8.4 'USD' 'per unit' $null $null), (Row 'WIDGET-H' 15 'USD' 'per unit' $null $null))
$r6[0].Old = 'was 9.10'; $r6[1].Old = 'was 16.50'
$c6 = @(@{ Title = 'Item'; Key = 'Item'; X = 30 }, @{ Title = 'Old price'; Key = 'Old'; X = 220 }, @{ Title = 'NEW price'; Key = 'Price'; X = 400 }, @{ Title = 'Cur'; Key = 'Cur'; X = 540 }, @{ Title = 'Unit'; Key = 'Unit'; X = 620 })
$r6[0].Strike = 'Old'; $r6[1].Strike = 'Old'
Save (Render @{ W = 820; H = 320; Bg = '#ffffff'; Fg = '#111111'; Font = 'Arial'; Size = 17; Head = @('Supplier Hotel - revised prices'); Cols = $c6; Rows = $r6; Foot = @('Old prices are crossed out and no longer apply.', 'New prices valid from 2026-11-12 until 2026-12-12') }) 'decoy-old-prices.png'
Answers 'decoy-old-prices.png' 'Supplier Hotel' $r6 '2026-11-12' '2026-12-12'

# 7. No prices at all: a note full of numbers. Nothing should be extracted.
Save (Render @{ W = 820; H = 300; Bg = '#ffffff'; Fg = '#111111'; Font = 'Arial'; Size = 17; Head = @('Meeting note', 'Team call on 2026-11-20 at 3 pm, room 4'); Cols = @(); Rows = @(); Foot = @('Phone the warehouse on 555-0182 about pallet 20261120.', '12 people invited, 3 declined. Reference: INV-DRAFT (not issued).') }) 'no-prices-note.png'
Answers 'no-prices-note.png' $null @() $null $null

# 8. A scan: a tilted page, turned into a JPEG here and wrapped as an image-only PDF by fixtures/labelled/vision/pdfs.ts.
$r8 = @((Row 'CLAMP-S' 2.1 'USD' 'per piece' $null $null), (Row 'CLAMP-M' 2.9 'USD' 'per piece' $null $null), (Row 'CLAMP-L' 3.75 'USD' 'per piece' $null $null))
Save (Render @{ W = 800; H = 330; Bg = '#fdfdfb'; Fg = '#1c1c1c'; Font = 'Arial'; Size = 17; Head = @('Supplier India Fasteners'); Cols = $c4; Rows = $r8; Foot = @('Valid from 2026-11-08 to 2026-12-08'); Tilt = 1.2; Speckle = 1200 }) 'scan-source.jpg' 70
Answers 'scan-source.jpg' 'Supplier India Fasteners' $r8 '2026-11-08' '2026-12-08'
# --- Harder documents -----------------------------------------------------------------------------------------------------------------------------
# 9. A dense table: eleven rows in small type, codes made mostly of digits.
$r9 = @((Row 'SKU-40718' 14.2 'USD' 'per unit' $null $null), (Row 'SKU-40719' 14.85 'USD' 'per unit' $null $null), (Row 'SKU-51302' 3.05 'USD' 'per unit' $null $null), (Row 'SKU-51303' 3.4 'USD' 'per unit' $null $null), (Row 'SKU-60077' 118 'USD' 'per box' $null $null), (Row 'SKU-60078' 121.5 'USD' 'per box' $null $null), (Row 'SKU-72210' 0.62 'USD' 'per piece' $null $null), (Row 'SKU-72211' 0.67 'USD' 'per piece' $null $null), (Row 'SKU-80015' 45.9 'USD' 'per set' $null $null), (Row 'SKU-80016' 47.25 'USD' 'per set' $null $null), (Row 'SKU-90001' 9.99 'USD' 'per unit' $null $null))
$c9 = @(@{ Title = 'Item'; Key = 'Item'; X = 20 }, @{ Title = 'Price'; Key = 'Price'; X = 190 }, @{ Title = 'Cur'; Key = 'Cur'; X = 270 }, @{ Title = 'Unit'; Key = 'Unit'; X = 330 })
Save (Render @{ W = 520; H = 400; Bg = '#ffffff'; Fg = '#111111'; Font = 'Arial'; Size = 10; Head = @('Supplier Kilo Industrial'); Cols = $c9; Rows = $r9; Foot = @('All prices valid from 2026-11-01 to 2027-01-31') }) 'dense-table.png'
Answers 'dense-table.png' 'Supplier Kilo Industrial' $r9 '2026-11-01' '2027-01-31'

# 10. Handwriting-style type on a plain page.
$r10 = @((Row 'WIDGET-K' 7.5 'USD' 'each' $null $null), (Row 'WIDGET-L' 11.2 'USD' 'each' $null $null), (Row 'WIDGET-M' 19 'USD' 'each' $null $null))
$c10 = @(@{ Title = 'item'; Key = 'Item'; X = 30 }, @{ Title = 'price'; Key = 'Price'; X = 260 }, @{ Title = 'cur'; Key = 'Cur'; X = 380 }, @{ Title = 'per'; Key = 'Unit'; X = 470 })
Save (Render @{ W = 720; H = 300; Bg = '#fffef2'; Fg = '#1b2a6b'; Font = 'Ink Free'; Size = 22; Head = @('Supplier Lima (price note)'); Cols = $c10; Rows = $r10; Foot = @('good until 2026-12-20'); Tilt = -1.0 }) 'handwriting.png'
Answers 'handwriting.png' 'Supplier Lima' $r10 $null '2026-12-20'

# 11. Very small and very soft.
$r11 = @((Row 'NUT-M8' 0.12 'USD' 'per piece' $null $null), (Row 'NUT-M10' 0.18 'USD' 'per piece' $null $null))
$c11 = @(@{ Title = 'Item'; Key = 'Item'; X = 10 }, @{ Title = 'Price'; Key = 'Price'; X = 110 }, @{ Title = 'Cur'; Key = 'Cur'; X = 160 }, @{ Title = 'Unit'; Key = 'Unit'; X = 195 })
Save (Render @{ W = 300; H = 150; Bg = '#ffffff'; Fg = '#222222'; Font = 'Arial'; Size = 9; Head = @('Supplier Mike Hardware'); Cols = $c11; Rows = $r11; Foot = @('Valid 2026-11-01 to 2026-11-30'); Blur = 0.75 }) 'tiny-soft.png'
Answers 'tiny-soft.png' 'Supplier Mike Hardware' $r11 '2026-11-01' '2026-11-30'

# 12. A sideways photo: the page is turned a quarter turn.
$r12 = @((Row 'DRUM-50L' 31 'USD' 'per drum' $null $null), (Row 'DRUM-200L' 98.5 'USD' 'per drum' $null $null))
$page12 = Render @{ W = 760; H = 300; Bg = '#ffffff'; Fg = '#111111'; Font = 'Arial'; Size = 17; Head = @('Supplier November Drums'); Cols = $c4; Rows = $r12; Foot = @('Valid from 2026-11-10 to 2026-12-10') }
$page12.RotateFlip([System.Drawing.RotateFlipType]::Rotate90FlipNone)
Save $page12 'sideways.png'
Answers 'sideways.png' 'Supplier November Drums' $r12 '2026-11-10' '2026-12-10'

# 13. Two currencies on one page, and a conversion note that is not a price.
$r13 = @((Row 'CHAIR-A' 40 'USD' 'per unit' $null $null), (Row 'CHAIR-B' 55 'USD' 'per unit' $null $null), (Row 'DESK-A' 410 'MYR' 'per unit' $null $null), (Row 'DESK-B' 560 'MYR' 'per unit' $null $null))
$c13 = @(@{ Title = 'Item'; Key = 'Item'; X = 30 }, @{ Title = 'Price'; Key = 'Price'; X = 250 }, @{ Title = 'Cur'; Key = 'Cur'; X = 360 }, @{ Title = 'Unit'; Key = 'Unit'; X = 450 })
Save (Render @{ W = 780; H = 380; Bg = '#ffffff'; Fg = '#111111'; Font = 'Arial'; Size = 17; Head = @('Supplier Oscar Furniture', 'Imported lines in USD, local lines in MYR'); Cols = $c13; Rows = $r13; Foot = @('For information only: 1 USD = 4.50 MYR.', 'Valid from 2026-11-01 to 2026-11-30') }) 'two-currencies.png'
Answers 'two-currencies.png' 'Supplier Oscar Furniture' $r13 '2026-11-01' '2026-11-30'

# 14. Coloured band and shaded rows with pale text.
$r14 = @((Row 'LAMP-1' 18.4 'USD' 'per unit' $null $null), (Row 'LAMP-2' 23.9 'USD' 'per unit' $null $null), (Row 'LAMP-3' 31 'USD' 'per unit' $null $null))
$c14 = @(@{ Title = 'Item'; Key = 'Item'; X = 30 }, @{ Title = 'Price'; Key = 'Price'; X = 250 }, @{ Title = 'Cur'; Key = 'Cur'; X = 360 }, @{ Title = 'Unit'; Key = 'Unit'; X = 450 })
Save (Render @{ W = 740; H = 330; Bg = '#2b4a7a'; Fg = '#e8eef8'; Font = 'Arial'; Size = 17; Head = @('Supplier Papa Lighting'); Cols = $c14; Rows = $r14; Foot = @('Valid from 2026-11-06 to 2026-12-06') }) 'shaded.png'
Answers 'shaded.png' 'Supplier Papa Lighting' $r14 '2026-11-06' '2026-12-06'
Write-Host 'done'
