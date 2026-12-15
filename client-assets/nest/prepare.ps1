param([Parameter(Mandatory)][string]$OutputPage)

$ErrorActionPreference = 'Stop'
$page = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'index.html'))
$script = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'scene.js'))
$room = [Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $PSScriptRoot 'whale_nest_room.jpg')))
$sprites = [Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $PSScriptRoot 'whale_nest_sprites.png')))
$riceBowl = [Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $PSScriptRoot 'whale_rice_bowl.png')))
$table = [Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $PSScriptRoot 'whale_nest_table.png')))
$page = $page.Replace('@ROOM@', $room).Replace('@SPRITES@', $sprites).Replace('@RICE_BOWL@', $riceBowl).Replace('@NEST_TABLE@', $table)
$engine = [IO.File]::ReadAllText((Join-Path $PSScriptRoot '../../server/nest-engine.mjs')).Replace('export ', '')
$stride = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'stride.mjs')).Replace('export ', '')
$art = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'seaside.js'))
$pack = [IO.File]::ReadAllText((Join-Path $PSScriptRoot '../../server/nest-pack.mjs')).Replace('export ', '')
$bundles = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'bundles.js'))
# Reuse the shipped characters without installing their rooms or furniture.
$roles = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'roles.js'))
foreach ($asset in 'acorn-character.zip','acorn-outfit.zip','moonlit-nest.json') {
    $bytes = [IO.File]::ReadAllBytes((Join-Path $PSScriptRoot "../../examples/$asset"))
    $roles = $roles.Replace('@' + $asset + '@', [Convert]::ToBase64String($bytes))
}
$workshop = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'workshop.js'))
$studio = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'studio.js'))
$styles = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'studio.css'))
$styles += [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'workshop.css'))
foreach ($sheet in 'moon','sea','actions') {
    $data = [Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $PSScriptRoot "whale_$sheet.webp")))
    $styles = $styles.Replace('@' + $sheet.ToUpperInvariant() + '@', $data)
}
foreach ($sheet in 'side0','side1','side2','front','serve','back','bring','quiet','reach','lap') {
    $data = [Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $PSScriptRoot "whale_$sheet.webp")))
    $studio = $studio.Replace('@' + $sheet.ToUpperInvariant() + '@', $data)
}
$page = $page.Replace('</head>', "<style>$styles</style></head>")
$page = $page.Replace('<!-- scene -->', "<script>(()=>{ $engine`n$stride`n$art`n$pack`n$bundles`n$roles`n$workshop`n$studio`n$script`n})();</script>")
$destination = [IO.Path]::GetFullPath($OutputPage)
[void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($destination))
[IO.File]::WriteAllText($destination, $page, [Text.UTF8Encoding]::new($false))
