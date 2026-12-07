# INKBEAT DUB STUDIO - dependency-free static file server for the prebuilt
# workbench (dist\). Uses a raw TcpListener bound to 127.0.0.1 only, so it
# needs no admin rights / URL ACL and is not reachable from the network.
# Only GET/HEAD, no directory listing, path traversal rejected.
param(
  [int]$Port = 8765,
  [string]$Root = ''
)
$ErrorActionPreference = 'Stop'
# Resolve dist\ here (not in the param default): older Windows PowerShell leaves $PSScriptRoot empty there.
if (-not $Root) {
  $here = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
  $Root = Join-Path (Split-Path -Parent $here) 'dist'
}
$Root = [System.IO.Path]::GetFullPath($Root).TrimEnd([System.IO.Path]::DirectorySeparatorChar)
$RootPrefix = $Root + [System.IO.Path]::DirectorySeparatorChar
$types = @{
  '.html' = 'text/html; charset=utf-8'; '.js' = 'text/javascript; charset=utf-8'; '.mjs' = 'text/javascript; charset=utf-8'; '.onnx' = 'application/octet-stream'; '.css' = 'text/css; charset=utf-8'
  '.wasm' = 'application/wasm'; '.json' = 'application/json'; '.mp4' = 'video/mp4'; '.srt' = 'text/plain; charset=utf-8'
  '.wav' = 'audio/wav'; '.png' = 'image/png'; '.svg' = 'image/svg+xml'; '.txt' = 'text/plain; charset=utf-8'; '.md' = 'text/plain; charset=utf-8'; '.webmanifest' = 'application/manifest+json'
}
$listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $Port)
$listener.Start()
Write-Host "INKBEAT preview server: http://127.0.0.1:$Port/  (root: $Root)  Ctrl+C or STOP_PREVIEW.bat to stop"

function Send([System.Net.Sockets.NetworkStream]$s, [int]$code, [string]$reason, [string]$ctype, [byte[]]$body, [bool]$head) {
  $hdr = "HTTP/1.1 $code $reason`r`nContent-Type: $ctype`r`nContent-Length: $($body.Length)`r`nCache-Control: no-cache`r`nX-Content-Type-Options: nosniff`r`nConnection: close`r`n`r`n"
  $hb = [System.Text.Encoding]::ASCII.GetBytes($hdr)
  $s.Write($hb, 0, $hb.Length)
  if (-not $head -and $body.Length -gt 0) { $s.Write($body, 0, $body.Length) }
}

try {
  while ($true) {
    $client = $listener.AcceptTcpClient()
    try {
      $client.ReceiveTimeout = 5000
      $stream = $client.GetStream()
      $reader = [System.IO.StreamReader]::new($stream, [System.Text.Encoding]::ASCII, $false, 4096, $true)
      $line = $reader.ReadLine()
      while ($true) { $h = $reader.ReadLine(); if ($null -eq $h -or $h -eq '') { break } }
      if (-not $line) { continue }
      $parts = $line.Split(' ')
      $method = $parts[0]; $target = if ($parts.Length -gt 1) { $parts[1] } else { '/' }
      if ($method -ne 'GET' -and $method -ne 'HEAD') { Send $stream 405 'Method Not Allowed' 'text/plain' ([byte[]]@()) $false; continue }
      $path = [System.Uri]::UnescapeDataString(($target -split '\?')[0])
      if ($path.EndsWith('/')) { $path += 'index.html' }
      $full = [System.IO.Path]::GetFullPath((Join-Path $Root ($path.TrimStart('/').Replace('/', [System.IO.Path]::DirectorySeparatorChar))))
      if (-not $full.StartsWith($RootPrefix, [System.StringComparison]::OrdinalIgnoreCase)) { Send $stream 403 'Forbidden' 'text/plain' ([byte[]]@()) $false; continue }
      if (-not [System.IO.File]::Exists($full)) { Send $stream 404 'Not Found' 'text/plain' ([System.Text.Encoding]::ASCII.GetBytes('not found')) ($method -eq 'HEAD'); continue }
      $ext = [System.IO.Path]::GetExtension($full).ToLowerInvariant()
      $ctype = if ($types.ContainsKey($ext)) { $types[$ext] } else { 'application/octet-stream' }
      Send $stream 200 'OK' $ctype ([System.IO.File]::ReadAllBytes($full)) ($method -eq 'HEAD')
    } catch {
      # client disconnected or timed out; keep serving
    } finally {
      $client.Close()
    }
  }
} finally {
  $listener.Stop()
}
